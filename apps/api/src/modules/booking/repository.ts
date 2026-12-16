import type { BookingStatus, PassengerInput, TravelClass } from '@railway/shared';
import { sql } from 'kysely';
import type { DbOrTx } from '../../platform/db.js';
import { ConcurrencyConflictError } from '../../platform/errors.js';
import { generatePnr } from './domain/pnr.js';
import './schema.js';

const PNR_ATTEMPTS = 5;

export interface NewBooking {
  userId: string;
  trainRunId: number;
  travelClass: TravelClass;
  fromStopSeq: number;
  toStopSeq: number;
  trainNumber: string;
  fromStation: string;
  toStation: string;
  boardingAt: Date;
  totalMinor: number;
  holdTtlSeconds: number;
}

/**
 * Inserts a HELD booking with a fresh PNR. A PNR collision uses ON CONFLICT DO NOTHING and retries
 * with a new number — a plain failed INSERT would abort the surrounding transaction.
 * hold_expires_at uses the transaction's now(), identical to the seat holds' expires_at.
 */
export async function insertHeldBooking(db: DbOrTx, b: NewBooking) {
  for (let attempt = 0; attempt < PNR_ATTEMPTS; attempt++) {
    const { holdTtlSeconds, ...values } = b;
    const row = await db
      .insertInto('bookings')
      .values({
        ...values,
        pnr: generatePnr(),
        status: 'HELD',
        holdExpiresAt: sql`now() + make_interval(secs => ${holdTtlSeconds})`,
        confirmedAt: null,
      })
      .onConflict((oc) => oc.constraint('bookings_pnr_key').doNothing())
      .returning(['id', 'pnr'])
      .executeTakeFirst();
    if (row) return row;
  }
  throw new Error(`could not allocate a unique PNR in ${PNR_ATTEMPTS} attempts`);
}

export function insertPassengers(
  db: DbOrTx,
  bookingId: string,
  passengers: readonly PassengerInput[],
  fareMinor: number,
) {
  return db
    .insertInto('bookingPassengers')
    .values(
      passengers.map((p, i) => ({
        bookingId,
        seq: i + 1,
        fullName: p.fullName,
        age: p.age,
        gender: p.gender,
        berthPreference: p.berthPreference ?? null,
        fareMinor,
      })),
    )
    .returning(['id', 'seq'])
    .execute();
}

export function insertEvent(
  db: DbOrTx,
  e: {
    bookingId: string;
    fromStatus: BookingStatus | null;
    toStatus: BookingStatus;
    actor: string;
    reason?: string;
  },
) {
  return db
    .insertInto('bookingEvents')
    .values({ ...e, reason: e.reason ?? null })
    .execute();
}

const bookingColumns = [
  'id',
  'pnr',
  'userId',
  'status',
  'trainRunId',
  'trainNumber',
  'fromStation',
  'toStation',
  'boardingAt',
  'travelClass',
  'holdExpiresAt',
  'totalMinor',
  'currency',
  'version',
  'createdAt',
] as const;

/** Locks one booking row (lock order: after any allocation advisory lock, before allocations). */
export function lockBooking(db: DbOrTx, id: string) {
  return db
    .selectFrom('bookings')
    .select(bookingColumns)
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
}

export function findBookings(
  db: DbOrTx,
  where: { ids?: readonly string[]; pnr?: string; userId?: string },
) {
  let q = db.selectFrom('bookings').select(bookingColumns).orderBy('createdAt', 'desc').limit(50);
  if (where.ids) q = q.where('id', 'in', where.ids);
  if (where.pnr) q = q.where('pnr', '=', where.pnr);
  if (where.userId) q = q.where('userId', '=', where.userId);
  return q.execute();
}

export function findPassengers(db: DbOrTx, bookingIds: readonly string[]) {
  if (bookingIds.length === 0) return Promise.resolve([]);
  return db
    .selectFrom('bookingPassengers')
    .select([
      'id',
      'bookingId',
      'seq',
      'fullName',
      'age',
      'gender',
      'status',
      'fareMinor',
      'refundMinor',
      'berthPreference',
    ])
    .where('bookingId', 'in', bookingIds)
    .orderBy('bookingId')
    .orderBy('seq')
    .execute();
}

/**
 * Conditional status change (invariant I8): only applies if the booking is still in `from`.
 * Bumps the version, clears the hold expiry when leaving HELD, and stamps confirmation.
 */
export async function updateStatus(
  db: DbOrTx,
  id: string,
  from: BookingStatus,
  to: BookingStatus,
): Promise<void> {
  const res = await db
    .updateTable('bookings')
    .set({
      status: to,
      version: sql`version + 1`,
      updatedAt: sql`now()`,
      holdExpiresAt: to === 'HELD' ? sql`hold_expires_at` : null,
      ...(to === 'CONFIRMED' && from !== 'PARTIALLY_CANCELLED' ? { confirmedAt: sql`now()` } : {}),
    })
    .where('id', '=', id)
    .where('status', '=', from)
    .executeTakeFirst();
  // Callers hold the row lock, so a mismatch means a lock-ordering bug, never a normal race.
  if (res.numUpdatedRows !== 1n)
    throw new ConcurrencyConflictError(`booking ${id} was not ${from}`);
}

/** Overdue HELD bookings, oldest first, skipping rows another sweeper is processing. */
export function lockOverdueHolds(db: DbOrTx, limit: number) {
  return db
    .selectFrom('bookings')
    .select(['id', 'status'])
    .where('status', '=', 'HELD')
    .where('holdExpiresAt', '<=', sql<Date>`now()`)
    .orderBy('holdExpiresAt')
    .limit(limit)
    .forUpdate()
    .skipLocked()
    .execute();
}

/** Locks a booking for payment work and reports whether its hold is still live (DB clock). */
export function lockForPayment(db: DbOrTx, id: string) {
  return db
    .selectFrom('bookings')
    .select(['id', 'userId', 'status', 'totalMinor', 'currency'])
    .select(sql<boolean>`hold_expires_at IS NOT NULL AND hold_expires_at > now()`.as('holdLive'))
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
}

export function findBookingForReallocation(db: DbOrTx, id: string) {
  return db
    .selectFrom('bookings')
    .select([
      'id',
      'status',
      'trainRunId',
      'travelClass',
      'fromStation',
      'toStation',
      'fromStopSeq',
      'toStopSeq',
    ])
    .where('id', '=', id)
    .executeTakeFirst();
}

/** The database clock (invariant I9): business time checks never use the app server's clock. */
export async function dbNow(db: DbOrTx): Promise<Date> {
  const { rows } = await sql<{ now: Date }>`SELECT now() AS now`.execute(db);
  const now = rows[0]?.now;
  if (!now) throw new Error('database returned no time');
  return now;
}

export async function markPassengersCancelled(
  db: DbOrTx,
  refunds: readonly { passengerId: string; refundMinor: number }[],
): Promise<void> {
  for (const r of refunds) {
    const res = await db
      .updateTable('bookingPassengers')
      .set({ status: 'CANCELLED', cancelledAt: sql`now()`, refundMinor: r.refundMinor })
      .where('id', '=', r.passengerId)
      .where('status', '=', 'ACTIVE')
      .executeTakeFirst();
    if (res.numUpdatedRows !== 1n) throw new Error(`passenger ${r.passengerId} was not ACTIVE`);
  }
}

/** Bookings of a run that still need action after the run was cancelled. */
export async function findActiveBookingIdsForRun(db: DbOrTx, trainRunId: number): Promise<string[]> {
  const rows = await db
    .selectFrom('bookings')
    .select('id')
    .where('trainRunId', '=', trainRunId)
    .where('status', 'in', ['HELD', 'CONFIRMED', 'PARTIALLY_CANCELLED'])
    .orderBy('id')
    .execute();
  return rows.map((r) => r.id);
}

export function findSummary(db: DbOrTx, bookingId: string) {
  return db
    .selectFrom('bookings')
    .select(['id', 'userId', 'pnr', 'status', 'trainNumber', 'fromStation', 'toStation', 'boardingAt', 'totalMinor'])
    .where('id', '=', bookingId)
    .executeTakeFirst();
}

export async function countsByStatus(db: DbOrTx) {
  return db
    .selectFrom('bookings')
    .select(['status', sql<number>`count(*)::int`.as('n')])
    .groupBy('status')
    .execute();
}

/** HELD bookings more than a minute past expiry: the sweeper is behind or down. */
export async function countOverdueHolds(db: DbOrTx): Promise<number> {
  const row = await db
    .selectFrom('bookings')
    .select(sql<number>`count(*)::int`.as('n'))
    .where('status', '=', 'HELD')
    .where('holdExpiresAt', '<', sql<Date>`now() - interval '1 minute'`)
    .executeTakeFirstOrThrow();
  return row.n;
}
