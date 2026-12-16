import type { CoachInput, TravelClass } from '@railway/shared';
import { sql } from 'kysely';
import { jsonb, type DbOrTx } from '../../platform/db.js';
import type { FreeSeat, SeatAssignment } from './domain/seat-selection.js';
import type { ReleaseReason } from './schema.js';
import './schema.js';

/**
 * Materializes one row per berth for each run, in a single statement whose parameter count does
 * not grow with the number of runs or berths.
 */
export async function insertRunSeats(
  db: DbOrTx,
  trainRunIds: readonly number[],
  coaches: readonly CoachInput[],
): Promise<void> {
  if (trainRunIds.length === 0) return;
  await sql`
    INSERT INTO run_seats (train_run_id, coach_code, seat_number, travel_class, berth_type)
    SELECT r.id, c.coach_code, (b ->> 'number')::smallint, c.travel_class, b ->> 'type'
    FROM unnest(${trainRunIds}::bigint[]) AS r (id)
    CROSS JOIN jsonb_to_recordset(${jsonb(
      coaches.map((c) => ({
        coach_code: c.coachCode,
        travel_class: c.travelClass,
        berths: c.berths,
      })),
    )}) AS c (coach_code text, travel_class text, berths jsonb)
    CROSS JOIN jsonb_array_elements(c.berths) AS b
  `.execute(db);
}

// ───────────── allocations ─────────────

/**
 * Serializes allocators for one (run, class) until the transaction ends. Other runs and classes
 * proceed in parallel. Always the FIRST lock taken in an allocation (booking-invariants.md §4).
 */
export async function lockRunClass(db: DbOrTx, trainRunId: number, travelClass: TravelClass) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`alloc:${trainRunId}:${travelClass}`}, 0))`.execute(
    db,
  );
}

/**
 * Lazy expiry: holds past their expiry (by DB time) stop occupying seats. Rows are locked in id
 * order first (lock-ordering rule) so this cannot deadlock with a concurrent confirm/release of a
 * multi-passenger booking, which also locks in id order. Returns rows released.
 */
export async function releaseExpiredHolds(
  db: DbOrTx,
  trainRunId: number,
  travelClass: TravelClass,
) {
  const expired = await db
    .selectFrom('seatAllocations')
    .select('id')
    .where('trainRunId', '=', trainRunId)
    .where('travelClass', '=', travelClass)
    .where('status', '=', 'HELD')
    .where('expiresAt', '<=', sql<Date>`now()`)
    .orderBy('id')
    .forUpdate()
    .execute();
  if (expired.length === 0) return 0;
  const res = await db
    .updateTable('seatAllocations')
    .set({
      status: 'RELEASED',
      releasedReason: 'HOLD_EXPIRED',
      expiresAt: null,
      updatedAt: sql`now()`,
    })
    .where(
      'id',
      'in',
      expired.map((r) => r.id),
    )
    // Re-checked after acquiring the locks: a concurrent confirm may have won.
    .where('status', '=', 'HELD')
    .executeTakeFirst();
  return Number(res.numUpdatedRows);
}

export async function findFreeSeats(
  db: DbOrTx,
  q: { trainRunId: number; travelClass: TravelClass; fromStopSeq: number; toStopSeq: number },
): Promise<FreeSeat[]> {
  const { rows } = await sql<FreeSeat>`
    SELECT s.id AS "runSeatId", s.coach_code AS "coachCode", s.seat_number AS "seatNumber",
           s.berth_type AS "berthType"
    FROM run_seats s
    WHERE s.train_run_id = ${q.trainRunId} AND s.travel_class = ${q.travelClass}
      AND NOT EXISTS (
        SELECT 1 FROM seat_allocations a
        WHERE a.run_seat_id = s.id
          AND a.status IN ('HELD', 'CONFIRMED')
          AND a.segment && int4range(${q.fromStopSeq}, ${q.toStopSeq}))`.execute(db);
  return rows;
}

export async function insertHolds(
  db: DbOrTx,
  q: {
    trainRunId: number;
    travelClass: TravelClass;
    fromStopSeq: number;
    toStopSeq: number;
    bookingId: string;
    holdTtlSeconds: number;
  },
  assignments: readonly SeatAssignment[],
) {
  return db
    .insertInto('seatAllocations')
    .values(
      assignments.map((a) => ({
        trainRunId: q.trainRunId,
        runSeatId: a.runSeatId,
        travelClass: q.travelClass,
        segment: sql`int4range(${q.fromStopSeq}, ${q.toStopSeq})`,
        bookingId: q.bookingId,
        passengerId: a.passengerId,
        status: 'HELD' as const,
        expiresAt: sql`now() + make_interval(secs => ${q.holdTtlSeconds})`,
        releasedReason: null,
      })),
    )
    .returning(['id', 'passengerId', 'runSeatId', 'expiresAt'])
    .execute();
}

/** Locks a booking's not-yet-released allocations in id order (lock-ordering rule). */
export function lockBookingAllocations(
  db: DbOrTx,
  bookingId: string,
  passengerIds?: readonly string[],
) {
  let q = db
    .selectFrom('seatAllocations')
    .select(['id', 'status', 'passengerId'])
    .where('bookingId', '=', bookingId)
    .where('status', 'in', ['HELD', 'CONFIRMED'])
    .orderBy('id')
    .forUpdate();
  if (passengerIds) q = q.where('passengerId', 'in', passengerIds);
  return q.execute();
}

export async function setAllocationsStatus(
  db: DbOrTx,
  ids: readonly number[],
  change: { status: 'CONFIRMED' } | { status: 'RELEASED'; releasedReason: ReleaseReason },
) {
  if (ids.length === 0) return 0;
  const res = await db
    .updateTable('seatAllocations')
    .set({
      ...change,
      // Confirmed seats never expire; released ones no longer need an expiry.
      expiresAt: null,
      updatedAt: sql`now()`,
    })
    .where('id', 'in', ids)
    .executeTakeFirst();
  return Number(res.numUpdatedRows);
}

export interface AvailabilityQuery {
  trainRunId: number;
  fromStopSeq: number;
  toStopSeq: number;
}

/** Free seats per class for each (run, segment). Expired holds count as free. One query total. */
export async function countFreeSeats(db: DbOrTx, queries: readonly AvailabilityQuery[]) {
  if (queries.length === 0) return [];
  const { rows } = await sql<{ trainRunId: number; travelClass: TravelClass; free: number }>`
    SELECT q.run_id AS "trainRunId", s.travel_class AS "travelClass", count(*)::int AS free
    FROM unnest(${queries.map((q) => q.trainRunId)}::bigint[],
                ${queries.map((q) => q.fromStopSeq)}::int[],
                ${queries.map((q) => q.toStopSeq)}::int[]) AS q (run_id, f, t)
    JOIN run_seats s ON s.train_run_id = q.run_id
    WHERE NOT EXISTS (
      SELECT 1 FROM seat_allocations a
      WHERE a.run_seat_id = s.id
        AND a.status IN ('HELD', 'CONFIRMED')
        AND NOT (a.status = 'HELD' AND a.expires_at <= now())
        AND a.segment && int4range(q.f, q.t))
    GROUP BY q.run_id, s.travel_class`.execute(db);
  return rows;
}

export function findActiveSeats(db: DbOrTx, bookingIds: readonly string[]) {
  if (bookingIds.length === 0) return Promise.resolve([]);
  return db
    .selectFrom('seatAllocations as a')
    .innerJoin('runSeats as s', 's.id', 'a.runSeatId')
    .select([
      'a.bookingId',
      'a.passengerId',
      'a.status',
      's.coachCode',
      's.seatNumber',
      's.berthType',
    ])
    .where('a.bookingId', 'in', bookingIds)
    .where('a.status', 'in', ['HELD', 'CONFIRMED'])
    .execute();
}
