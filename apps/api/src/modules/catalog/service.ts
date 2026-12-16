import {
  TravelClass,
  type CoachInput,
  type CreateStationRequest,
  type CreateTrainRequest,
  type ScheduleRunsRequest,
  type SearchQuery,
  type SearchResult,
  type Station,
} from '@railway/shared';
import type { Db, Tx } from '../../platform/db.js';
import { emitEvent } from '../../platform/outbox.js';
import { fareMinor, serviceDates } from './domain/schedule.js';
import { validateTrainDefinition } from './domain/train-definition.js';
import {
  ClassNotOfferedError,
  InvalidScheduleError,
  InvalidTrainDefinitionError,
  JourneyNotFoundError,
  RunAlreadyCancelledError,
  RunNotFoundError,
  TrainNotFoundError,
  UnknownStationError,
} from './errors.js';
import * as repo from './repository.js';

/**
 * Port implemented by the inventory module and injected by the composition root, so catalog
 * never imports inventory. Runs inside the scheduling transaction: a run and its seats commit
 * together.
 */
export type RunSeatProvisioner = (
  tx: Tx,
  trainRunIds: readonly number[],
  coaches: readonly CoachInput[],
) => Promise<void>;

/** Port implemented by inventory: free seats per class for each run's searched segment. */
export type AvailabilityProvider = (
  db: Db,
  queries: readonly { trainRunId: number; fromStopSeq: number; toStopSeq: number }[],
) => Promise<Map<number, Partial<Record<TravelClass, number>>>>;

export function createStation(tx: Tx, input: CreateStationRequest): Promise<Station> {
  return repo.insertStation(tx, input);
}

export async function createTrain(tx: Tx, input: CreateTrainRequest): Promise<{ number: string }> {
  const issues = validateTrainDefinition(input);
  if (issues.length > 0) throw new InvalidTrainDefinitionError(issues);

  const codes = input.stops.map((s) => s.stationCode);
  const found = await repo.findStationIds(tx, codes);
  const ids = new Map(found.map((s) => [s.code, s.id]));
  const missing = codes.filter((c) => !ids.has(c));
  if (missing.length > 0) throw new UnknownStationError(missing);

  await repo.insertTrain(tx, input, ids);
  return { number: input.number };
}

export async function scheduleRuns(
  tx: Tx,
  trainNumber: string,
  input: ScheduleRunsRequest,
  provisionSeats: RunSeatProvisioner,
) {
  const train = await repo.findTrainForScheduling(tx, trainNumber);
  if (!train) throw new TrainNotFoundError(trainNumber);

  let dates: string[];
  try {
    dates = serviceDates(input.fromDate, input.toDate, train.runsOn);
  } catch (err) {
    if (err instanceof RangeError) throw new InvalidScheduleError(err.message);
    throw err;
  }
  const created = await repo.insertRuns(tx, train.id, dates);
  await provisionSeats(
    tx,
    created.map((r) => r.trainRunId),
    train.coaches,
  );
  return created;
}

const CLASS_ORDER = TravelClass.options;

export async function search(
  db: Db,
  q: SearchQuery,
  availability: AvailabilityProvider,
): Promise<SearchResult[]> {
  const rows = await repo.searchRuns(db, q);
  const [rules, free] = await Promise.all([
    repo.fareRulesFor(db, [...new Set(rows.map((r) => r.trainId))]),
    availability(
      db,
      rows.map((r) => ({
        trainRunId: r.trainRunId,
        fromStopSeq: r.fromStopSeq,
        toStopSeq: r.toStopSeq,
      })),
    ),
  ]);

  return rows.map((r) => ({
    trainRunId: r.trainRunId,
    trainNumber: r.trainNumber,
    trainName: r.trainName,
    from: {
      code: r.fromCode,
      name: r.fromName,
      stopSeq: r.fromStopSeq,
      departsAt: r.departsAt.toISOString(),
    },
    to: {
      code: r.toCode,
      name: r.toName,
      stopSeq: r.toStopSeq,
      arrivesAt: r.arrivesAt.toISOString(),
    },
    durationMinutes: Math.round((r.arrivesAt.getTime() - r.departsAt.getTime()) / 60_000),
    distanceKm: r.distanceKm,
    bookable: r.bookable,
    classes: rules
      .filter((f) => f.trainId === r.trainId)
      .sort((a, b) => CLASS_ORDER.indexOf(a.travelClass) - CLASS_ORDER.indexOf(b.travelClass))
      .map((f) => ({
        travelClass: f.travelClass,
        fareMinor: fareMinor(f, r.distanceKm),
        currency: 'INR' as const,
        available: free.get(r.trainRunId)?.[f.travelClass] ?? 0,
      })),
  }));
}

export interface Journey {
  trainRunId: number;
  trainNumber: string;
  fromStopSeq: number;
  toStopSeq: number;
  /** Departure instant from the boarding station. */
  boardingAt: Date;
  distanceKm: number;
  /** Fare per passenger, minor units (INR). */
  fareMinor: number;
  bookable: boolean;
}

/** Everything booking needs to price and allocate a journey. Read-only. */
export async function resolveJourney(
  db: Db | Tx,
  input: { trainRunId: number; fromStation: string; toStation: string; travelClass: TravelClass },
): Promise<Journey> {
  const j = await repo.findJourney(db, input);
  if (!j) throw new JourneyNotFoundError();
  const rule = await repo.fareRule(db, j.trainId, input.travelClass);
  if (!rule) throw new ClassNotOfferedError(input.travelClass);
  return {
    trainRunId: j.trainRunId,
    trainNumber: j.trainNumber,
    fromStopSeq: j.fromStopSeq,
    toStopSeq: j.toStopSeq,
    boardingAt: j.boardingAt,
    distanceKm: j.distanceKm,
    fareMinor: fareMinor(rule, j.distanceKm),
    bookable: j.bookable,
  };
}

/**
 * Operator cancels a whole train run. The run stops being bookable at once (search, holds and late
 * re-allocations all check it); its bookings are cancelled with full refunds by the booking module,
 * driven by the TrainRunCancelled event and a DB-driven backstop.
 */
export async function cancelRun(tx: Tx, trainRunId: number, actor: string): Promise<{ trainRunId: number }> {
  const result = await repo.markRunCancelled(tx, trainRunId);
  if (result === 'MISSING') throw new RunNotFoundError(trainRunId);
  if (result === 'ALREADY') throw new RunAlreadyCancelledError(trainRunId);
  await emitEvent(tx, {
    eventType: 'TrainRunCancelled',
    aggregateType: 'train_run',
    aggregateId: String(trainRunId),
    payload: { trainRunId, actor },
  });
  return { trainRunId };
}

export function recentlyCancelledRuns(db: Db, withinDays = 30): Promise<number[]> {
  return repo.findRecentlyCancelledRuns(db, withinDays);
}
