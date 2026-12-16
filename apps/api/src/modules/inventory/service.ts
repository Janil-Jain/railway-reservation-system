import type { BerthType, TravelClass } from '@railway/shared';
import type { DbOrTx, Tx } from '../../platform/db.js';
import { translatePgError } from '../../platform/errors.js';
import { selectSeats, type PassengerRequest } from './domain/seat-selection.js';
import { SeatsUnavailableError } from './errors.js';
import * as repo from './repository.js';
import type { ReleaseReason } from './schema.js';

export interface HoldRequest {
  trainRunId: number;
  travelClass: TravelClass;
  fromStopSeq: number;
  toStopSeq: number;
  bookingId: string;
  passengers: readonly PassengerRequest[];
  holdTtlSeconds: number;
}

export interface HeldSeat {
  allocationId: number;
  passengerId: string;
  runSeatId: number;
  coachCode: string;
  seatNumber: number;
  berthType: string;
  expiresAt: Date;
}

/**
 * Holds one seat per passenger for the segment, inside the CALLER's transaction
 * (booking-invariants.md §4). All or nothing: throws SeatsUnavailableError and holds nothing if
 * there are not enough free seats.
 */
export async function holdSeats(tx: Tx, req: HoldRequest): Promise<HeldSeat[]> {
  const { fromStopSeq: from, toStopSeq: to } = req;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to <= from) {
    throw new RangeError(`Invalid segment [${from}, ${to})`);
  }
  if (req.passengers.length === 0) throw new RangeError('At least one passenger is required');

  await repo.lockRunClass(tx, req.trainRunId, req.travelClass); // 1. serialize allocators
  await repo.releaseExpiredHolds(tx, req.trainRunId, req.travelClass); // 2. lazy expiry
  const free = await repo.findFreeSeats(tx, req); // 3. candidates
  const picked = selectSeats(free, req.passengers); // 4. choose (pure)
  if (!picked) throw new SeatsUnavailableError(free.length);

  let inserted;
  try {
    inserted = await repo.insertHolds(tx, req, picked); // 5. the exclusion constraint is the backstop
  } catch (err) {
    throw translatePgError(err, {
      seat_allocations_no_overlap: () => new SeatsUnavailableError(free.length),
    });
  }
  const byPassenger = new Map(inserted.map((r) => [r.passengerId, r]));
  return picked.map((p) => {
    const row = byPassenger.get(p.passengerId);
    if (!row?.expiresAt) throw new Error('hold row missing after insert');
    return {
      allocationId: row.id,
      passengerId: p.passengerId,
      runSeatId: p.runSeatId,
      coachCode: p.coachCode,
      seatNumber: p.seatNumber,
      berthType: p.berthType,
      expiresAt: row.expiresAt,
    };
  });
}

/**
 * Turns a booking's holds into confirmed allocations — all `expectedCount` of them or none.
 * Returns false (changing nothing) if any hold was already released, e.g. lazily after expiry by a
 * competing allocator. Expiry itself does not block confirmation; only release does (state, not
 * clock). Idempotent: a booking already confirmed returns true.
 */
export async function confirmAllocations(
  tx: Tx,
  bookingId: string,
  expectedCount: number,
): Promise<boolean> {
  const rows = await repo.lockBookingAllocations(tx, bookingId);
  const held = rows.filter((r) => r.status === 'HELD');
  const confirmed = rows.filter((r) => r.status === 'CONFIRMED');
  if (confirmed.length === expectedCount && held.length === 0) return true;
  if (held.length !== expectedCount || confirmed.length > 0) return false;
  await repo.setAllocationsStatus(
    tx,
    held.map((r) => r.id),
    { status: 'CONFIRMED' },
  );
  return true;
}

/** Releases a booking's active allocations (optionally only some passengers). Returns how many. */
export async function releaseAllocations(
  tx: Tx,
  input: { bookingId: string; passengerIds?: readonly string[]; reason: ReleaseReason },
): Promise<number> {
  const rows = await repo.lockBookingAllocations(tx, input.bookingId, input.passengerIds);
  return repo.setAllocationsStatus(
    tx,
    rows.map((r) => r.id),
    { status: 'RELEASED', releasedReason: input.reason },
  );
}

export type Availability = Map<number, Partial<Record<TravelClass, number>>>;

/**
 * Free seats per class for each run's segment (approximate the moment it is read; the hold is
 * authoritative). Expects at most one query per run.
 */
export async function availableSeats(
  db: DbOrTx,
  queries: readonly repo.AvailabilityQuery[],
): Promise<Availability> {
  if (new Set(queries.map((q) => q.trainRunId)).size !== queries.length) {
    throw new RangeError('availableSeats expects one segment per run');
  }
  const result: Availability = new Map(queries.map((q) => [q.trainRunId, {}]));
  for (const row of await repo.countFreeSeats(db, queries)) {
    const entry = result.get(row.trainRunId);
    if (entry) entry[row.travelClass] = row.free;
  }
  return result;
}

export interface SeatOfPassenger {
  bookingId: string;
  passengerId: string;
  status: 'HELD' | 'CONFIRMED';
  coachCode: string;
  seatNumber: number;
  berthType: BerthType;
}

/** Seats currently held or confirmed for these bookings (released allocations are omitted). */
export async function seatsForBookings(
  db: DbOrTx,
  bookingIds: readonly string[],
): Promise<SeatOfPassenger[]> {
  const rows = await repo.findActiveSeats(db, bookingIds);
  return rows.map((r) => ({
    ...r,
    status: r.status === 'CONFIRMED' ? 'CONFIRMED' : 'HELD',
  }));
}
