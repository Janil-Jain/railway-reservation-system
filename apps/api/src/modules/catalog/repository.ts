import type { CoachInput, CreateTrainRequest, Station, TravelClass } from '@railway/shared';
import { sql } from 'kysely';
import { jsonb, type DbOrTx } from '../../platform/db.js';
import { translatePgError } from '../../platform/errors.js';
import { StationExistsError, TrainExistsError } from './errors.js';
import './schema.js';

/** Booking opens this long before the origin departure (advance reservation period). */
export const BOOKING_WINDOW_DAYS = 120;

export async function insertStation(db: DbOrTx, s: Station): Promise<Station> {
  try {
    return await db
      .insertInto('stations')
      .values(s)
      .returning(['code', 'name', 'timezone'])
      .executeTakeFirstOrThrow();
  } catch (err) {
    throw translatePgError(err, { stations_code_key: () => new StationExistsError(s.code) });
  }
}

export function listStations(db: DbOrTx, prefix?: string): Promise<Station[]> {
  let q = db.selectFrom('stations').select(['code', 'name', 'timezone']).orderBy('code').limit(50);
  if (prefix) {
    const like = `${prefix.replace(/[%_\\]/g, '\\$&')}%`;
    q = q.where((eb) => eb.or([eb('code', 'ilike', like), eb('name', 'ilike', like)]));
  }
  return q.execute();
}

export function findStationIds(db: DbOrTx, codes: readonly string[]) {
  return db.selectFrom('stations').select(['id', 'code']).where('code', 'in', codes).execute();
}

function requireId(ids: ReadonlyMap<string, number>, code: string): number {
  const id = ids.get(code);
  if (id === undefined) throw new Error(`station ${code} was not resolved before insertTrain`);
  return id;
}

export async function insertTrain(
  db: DbOrTx,
  t: CreateTrainRequest,
  stationIds: ReadonlyMap<string, number>,
): Promise<number> {
  let trainId: number;
  try {
    ({ id: trainId } = await db
      .insertInto('trains')
      .values({
        number: t.number,
        name: t.name,
        departureTime: t.departureTime,
        runsOn: sql<number[]>`${t.runsOn}::smallint[]`,
      })
      .returning('id')
      .executeTakeFirstOrThrow());
  } catch (err) {
    throw translatePgError(err, { trains_number_key: () => new TrainExistsError(t.number) });
  }

  await db
    .insertInto('trainStops')
    .values(
      t.stops.map((s, i) => ({
        trainId,
        stopSeq: i + 1,
        stationId: requireId(stationIds, s.stationCode),
        arrivalOffsetMin: s.arrivalOffsetMin,
        departureOffsetMin: s.departureOffsetMin,
        distanceKm: s.distanceKm,
      })),
    )
    .execute();
  await db
    .insertInto('coachLayouts')
    .values(
      t.coaches.map((c) => ({
        trainId,
        coachCode: c.coachCode,
        travelClass: c.travelClass,
        berths: jsonb(c.berths),
      })),
    )
    .execute();
  await db
    .insertInto('fareRules')
    .values(t.fares.map((f) => ({ trainId, ...f })))
    .execute();
  return trainId;
}

export async function findTrainForScheduling(db: DbOrTx, number: string) {
  const train = await db
    .selectFrom('trains')
    .select(['id', 'runsOn'])
    .where('number', '=', number)
    .executeTakeFirst();
  if (!train) return undefined;
  const coaches = await db
    .selectFrom('coachLayouts')
    .select(['coachCode', 'travelClass', 'berths'])
    .where('trainId', '=', train.id)
    .orderBy('id')
    .execute();
  return { ...train, coaches: coaches satisfies CoachInput[] };
}

/**
 * Inserts runs for the given service dates; dates that already have a run are skipped
 * (ON CONFLICT DO NOTHING), so concurrent or repeated scheduling never duplicates a run.
 * Departure = origin's local date + departure time, interpreted in the origin's time zone.
 */
export async function insertRuns(db: DbOrTx, trainId: number, dates: readonly string[]) {
  if (dates.length === 0) return [];
  const { rows } = await sql<{ trainRunId: number; serviceDate: string }>`
    INSERT INTO train_runs (train_id, service_date, departs_at, booking_opens_at)
    SELECT t.id, d.day,
           (d.day + t.departure_time) AT TIME ZONE s.timezone,
           ((d.day + t.departure_time) AT TIME ZONE s.timezone)
             - make_interval(days => ${BOOKING_WINDOW_DAYS})
    FROM trains t
    JOIN train_stops o ON o.train_id = t.id AND o.stop_seq = 1
    JOIN stations s ON s.id = o.station_id
    CROSS JOIN unnest(${dates}::date[]) AS d (day)
    WHERE t.id = ${trainId}
    ORDER BY d.day
    ON CONFLICT ON CONSTRAINT train_runs_train_date_key DO NOTHING
    RETURNING id AS "trainRunId", service_date AS "serviceDate"`.execute(db);
  return rows;
}

export interface SearchRow {
  trainRunId: number;
  trainId: number;
  trainNumber: string;
  trainName: string;
  fromCode: string;
  fromName: string;
  fromStopSeq: number;
  departsAt: Date;
  toCode: string;
  toName: string;
  toStopSeq: number;
  arrivesAt: Date;
  distanceKm: number;
  bookable: boolean;
}

const BOOKABLE = sql<boolean>`(r.status = 'SCHEDULED'
  AND now() >= r.booking_opens_at
  AND now() < r.departs_at + make_interval(mins => fs.departure_offset_min))`;

/**
 * Runs that call at `from` then later at `to`, leaving `from` on `date` in from's local time zone.
 * The service-date window covers trains that left their origin up to 7 days earlier.
 */
export async function searchRuns(
  db: DbOrTx,
  q: { from: string; to: string; date: string },
): Promise<SearchRow[]> {
  const { rows } = await sql<SearchRow>`
    SELECT r.id AS "trainRunId", t.id AS "trainId", t.number AS "trainNumber", t.name AS "trainName",
           fst.code AS "fromCode", fst.name AS "fromName", fs.stop_seq AS "fromStopSeq",
           r.departs_at + make_interval(mins => fs.departure_offset_min) AS "departsAt",
           tst.code AS "toCode", tst.name AS "toName", ts.stop_seq AS "toStopSeq",
           r.departs_at + make_interval(mins => ts.arrival_offset_min) AS "arrivesAt",
           ts.distance_km - fs.distance_km AS "distanceKm",
           ${BOOKABLE} AS "bookable"
    FROM train_runs r
    JOIN trains t ON t.id = r.train_id
    JOIN train_stops fs ON fs.train_id = t.id
    JOIN stations fst ON fst.id = fs.station_id AND fst.code = ${q.from}
    JOIN train_stops ts ON ts.train_id = t.id AND ts.stop_seq > fs.stop_seq
    JOIN stations tst ON tst.id = ts.station_id AND tst.code = ${q.to}
    WHERE r.status = 'SCHEDULED'
      AND r.service_date BETWEEN ${q.date}::date - 7 AND ${q.date}::date
      AND ((r.departs_at + make_interval(mins => fs.departure_offset_min))
            AT TIME ZONE fst.timezone)::date = ${q.date}::date
    ORDER BY "departsAt", t.number`.execute(db);
  return rows;
}

export function fareRulesFor(db: DbOrTx, trainIds: readonly number[]) {
  if (trainIds.length === 0) return Promise.resolve([]);
  return (
    db
      .selectFrom('fareRules as f')
      .select(['f.trainId', 'f.travelClass', 'f.baseMinor', 'f.perKmMinor'])
      // Only classes that actually have coaches on the train.
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom('coachLayouts as c')
            .select('c.id')
            .whereRef('c.trainId', '=', 'f.trainId')
            .whereRef('c.travelClass', '=', 'f.travelClass'),
        ),
      )
      .where('f.trainId', 'in', trainIds)
      .execute()
  );
}

export interface JourneyRow {
  trainRunId: number;
  trainId: number;
  trainNumber: string;
  fromStopSeq: number;
  toStopSeq: number;
  boardingAt: Date;
  distanceKm: number;
  bookable: boolean;
}

export async function findJourney(
  db: DbOrTx,
  q: { trainRunId: number; fromStation: string; toStation: string },
): Promise<JourneyRow | undefined> {
  const { rows } = await sql<JourneyRow>`
    SELECT r.id AS "trainRunId", t.id AS "trainId", t.number AS "trainNumber",
           fs.stop_seq AS "fromStopSeq", ts.stop_seq AS "toStopSeq",
           r.departs_at + make_interval(mins => fs.departure_offset_min) AS "boardingAt",
           ts.distance_km - fs.distance_km AS "distanceKm",
           ${BOOKABLE} AS "bookable"
    FROM train_runs r
    JOIN trains t ON t.id = r.train_id
    JOIN train_stops fs ON fs.train_id = t.id
    JOIN stations fst ON fst.id = fs.station_id AND fst.code = ${q.fromStation}
    JOIN train_stops ts ON ts.train_id = t.id AND ts.stop_seq > fs.stop_seq
    JOIN stations tst ON tst.id = ts.station_id AND tst.code = ${q.toStation}
    WHERE r.id = ${q.trainRunId}`.execute(db);
  return rows[0];
}

export function fareRule(db: DbOrTx, trainId: number, travelClass: TravelClass) {
  return db
    .selectFrom('fareRules as f')
    .select(['f.baseMinor', 'f.perKmMinor'])
    .where('f.trainId', '=', trainId)
    .where('f.travelClass', '=', travelClass)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('coachLayouts as c')
          .select('c.id')
          .whereRef('c.trainId', '=', 'f.trainId')
          .whereRef('c.travelClass', '=', 'f.travelClass'),
      ),
    )
    .executeTakeFirst();
}

/** SCHEDULED → CANCELLED, conditionally. Returns false if the run is missing or not scheduled. */
export async function markRunCancelled(db: DbOrTx, trainRunId: number): Promise<'CANCELLED' | 'MISSING' | 'ALREADY'> {
  const res = await db
    .updateTable('trainRuns')
    .set({ status: 'CANCELLED' })
    .where('id', '=', trainRunId)
    .where('status', '=', 'SCHEDULED')
    .executeTakeFirst();
  if (res.numUpdatedRows === 1n) return 'CANCELLED';
  const exists = await db.selectFrom('trainRuns').select('id').where('id', '=', trainRunId).executeTakeFirst();
  return exists ? 'ALREADY' : 'MISSING';
}

/** Runs cancelled recently (for the DB-driven backstop that cancels their bookings). */
export async function findRecentlyCancelledRuns(db: DbOrTx, withinDays: number): Promise<number[]> {
  const rows = await db
    .selectFrom('trainRuns')
    .select('id')
    .where('status', '=', 'CANCELLED')
    .where('departsAt', '>', sql<Date>`now() - make_interval(days => ${withinDays})`)
    .execute();
  return rows.map((r) => r.id);
}
