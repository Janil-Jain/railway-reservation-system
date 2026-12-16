import type {
  BookingStatus,
  BookingView,
  CancellationResponse,
  CreateBookingRequest,
  RefundView,
  User,
} from '@railway/shared';
import type { Db, DbOrTx, Tx } from '../../platform/db.js';
import { emitEvent } from '../../platform/outbox.js';
import { withTransaction } from '../../platform/tx.js';
import { resolveJourney } from '../catalog/index.js';
import { holdSeats, releaseAllocations, seatsForBookings } from '../inventory/index.js';
import { nextStatus, type BookingCommand } from './domain/booking-state.js';
import { cancellationRefund } from './domain/cancellation-policy.js';
import {
  AlreadyDepartedError,
  BookingClosedError,
  BookingNotCancellableError,
  BookingNotFoundError,
  PassengerNotActiveError,
  UnknownPassengerError,
} from './errors.js';
import * as repo from './repository.js';

/** Port implemented by payments: refund part of a booking's applied payment (inside our tx). */
export type RefundRequester = (
  tx: Tx,
  input: { bookingId: string; amountMinor: number; reason: 'PASSENGER_CANCELLED' | 'RUN_CANCELLED' },
) => Promise<void>;

/** Port implemented by payments: refunds of these bookings, for the booking view. */
export type RefundsLookup = (
  db: DbOrTx,
  bookingIds: readonly string[],
) => Promise<(RefundView & { bookingId: string })[]>;

export interface BookingDeps {
  holdTtlSeconds: number;
  requestRefund: RefundRequester;
  refundsFor: RefundsLookup;
}

const EVENT_FOR: Record<BookingStatus, string> = {
  HELD: 'BookingHeld',
  CONFIRMED: 'BookingConfirmed',
  PARTIALLY_CANCELLED: 'BookingPartiallyCancelled',
  CANCELLED: 'BookingCancelled',
  EXPIRED: 'BookingExpired',
  ABANDONED: 'BookingAbandoned',
};

/**
 * Creates a HELD booking and holds one seat per passenger — one transaction, all or nothing.
 * The booking row is inserted before the seats are held (allocations reference it); being a new,
 * uncommitted row it cannot be contended, so this does not break the lock order.
 */
export async function createBooking(
  tx: Tx,
  deps: BookingDeps,
  user: User,
  input: CreateBookingRequest,
): Promise<BookingView> {
  const journey = await resolveJourney(tx, {
    trainRunId: input.trainRunId,
    fromStation: input.from,
    toStation: input.to,
    travelClass: input.travelClass,
  });
  if (!journey.bookable) throw new BookingClosedError();

  const booking = await repo.insertHeldBooking(tx, {
    userId: user.id,
    trainRunId: journey.trainRunId,
    travelClass: input.travelClass,
    fromStopSeq: journey.fromStopSeq,
    toStopSeq: journey.toStopSeq,
    trainNumber: journey.trainNumber,
    fromStation: input.from,
    toStation: input.to,
    boardingAt: journey.boardingAt,
    totalMinor: journey.fareMinor * input.passengers.length,
    holdTtlSeconds: deps.holdTtlSeconds,
  });
  const passengers = await repo.insertPassengers(
    tx,
    booking.id,
    input.passengers,
    journey.fareMinor,
  );
  const bySeq = new Map(passengers.map((p) => [p.seq, p.id]));

  await holdSeats(tx, {
    trainRunId: journey.trainRunId,
    travelClass: input.travelClass,
    fromStopSeq: journey.fromStopSeq,
    toStopSeq: journey.toStopSeq,
    bookingId: booking.id,
    passengers: input.passengers.map((p, i) => ({
      passengerId: requireId(bySeq.get(i + 1)),
      berthPreference: p.berthPreference,
    })),
    holdTtlSeconds: deps.holdTtlSeconds,
  });

  await repo.insertEvent(tx, {
    bookingId: booking.id,
    fromStatus: null,
    toStatus: 'HELD',
    actor: `user:${user.id}`,
  });
  await emitEvent(tx, {
    eventType: EVENT_FOR.HELD,
    aggregateType: 'booking',
    aggregateId: booking.id,
    payload: { bookingId: booking.id, pnr: booking.pnr, trainRunId: journey.trainRunId },
  });
  return requireView(await loadViews(tx, deps, { ids: [booking.id] }));
}

/**
 * Applies a state-machine command to a booking the caller has already locked: validates the
 * transition, updates conditionally, and records the audit row and outbox event — same tx (I8, I10).
 */
export async function applyCommand(
  tx: Tx,
  booking: { id: string; status: BookingStatus },
  command: BookingCommand,
  actor: string,
  reason?: string,
  details: Record<string, unknown> = {},
): Promise<BookingStatus> {
  const to = nextStatus(booking.status, command);
  await repo.updateStatus(tx, booking.id, booking.status, to);
  await repo.insertEvent(tx, {
    bookingId: booking.id,
    fromStatus: booking.status,
    toStatus: to,
    actor,
    ...(reason ? { reason } : {}),
  });
  await emitEvent(tx, {
    eventType: EVENT_FOR[to],
    aggregateType: 'booking',
    aggregateId: booking.id,
    payload: { ...details, bookingId: booking.id, from: booking.status, to },
  });
  return to;
}

/** The user gives up a HELD booking; seats are released immediately. */
export async function abandonBooking(
  tx: Tx,
  deps: BookingDeps,
  user: User,
  bookingId: string,
): Promise<BookingView> {
  const booking = await repo.lockBooking(tx, bookingId);
  if (!booking || booking.userId !== user.id) throw new BookingNotFoundError();
  await applyCommand(tx, booking, 'ABANDON', `user:${user.id}`); // throws unless HELD
  await releaseAllocations(tx, { bookingId, reason: 'ABANDONED' });
  return requireView(await loadViews(tx, deps, { ids: [bookingId] }));
}

/**
 * Sweeper: expires up to `limit` overdue HELD bookings and releases their seats (some may already
 * have been released lazily by an allocator). Returns how many it expired.
 *
 * One booking per transaction, on purpose: a transaction holding several bookings' allocation
 * rows could deadlock with an allocator lazily releasing the same rows in id order. Holding a
 * single booking (and only its rows) can never form a cycle. SKIP LOCKED lets many sweepers share
 * the work.
 */
export async function expireHeldBookings(db: Db, limit = 100): Promise<number> {
  let expired = 0;
  while (expired < limit) {
    const done = await withTransaction(db, async (tx) => {
      const [b] = await repo.lockOverdueHolds(tx, 1);
      if (!b) return false;
      await applyCommand(tx, b, 'EXPIRE', 'system:hold-sweeper', 'hold expired');
      await releaseAllocations(tx, { bookingId: b.id, reason: 'HOLD_EXPIRED' });
      return true;
    });
    if (!done) break;
    expired++;
  }
  return expired;
}

export async function getBookingByPnr(
  db: Db,
  deps: BookingDeps,
  viewer: User,
  pnr: string,
): Promise<BookingView> {
  const [view] = await loadViews(db, deps, { pnr });
  // Someone else's booking is reported as missing: PNRs must not be probeable.
  if (!view || (view.userId !== viewer.id && viewer.role !== 'ADMIN'))
    throw new BookingNotFoundError();
  return stripOwner(view);
}

export async function listBookings(db: Db, deps: BookingDeps, user: User): Promise<BookingView[]> {
  return (await loadViews(db, deps, { userId: user.id })).map(stripOwner);
}

/**
 * Cancels some passengers of a confirmed booking (booking-invariants.md §8). One transaction, lock
 * order booking → allocations → payment intent → refunds: release their seats (sellable at once),
 * record each passenger's policy refund, move the booking to PARTIALLY_CANCELLED or CANCELLED, and
 * request one refund for the total (Σ refunds ≤ captured is enforced by payments, I5).
 */
export async function cancelPassengers(
  tx: Tx,
  deps: BookingDeps,
  user: User,
  bookingId: string,
  passengerIds: readonly string[],
): Promise<CancellationResponse> {
  const booking = await repo.lockBooking(tx, bookingId);
  if (!booking || booking.userId !== user.id) throw new BookingNotFoundError();
  if (booking.status !== 'CONFIRMED' && booking.status !== 'PARTIALLY_CANCELLED') {
    throw new BookingNotCancellableError(booking.status);
  }
  const now = await repo.dbNow(tx);
  if (booking.boardingAt <= now) throw new AlreadyDepartedError();

  const requested = [...new Set(passengerIds)];
  const passengers = await repo.findPassengers(tx, [bookingId]);
  const byId = new Map(passengers.map((p) => [p.id, p]));
  const unknown = requested.filter((id) => !byId.has(id));
  if (unknown.length > 0) throw new UnknownPassengerError(unknown);
  const inactive = requested.filter((id) => byId.get(id)?.status !== 'ACTIVE');
  if (inactive.length > 0) throw new PassengerNotActiveError(inactive);

  const refunds = requested.map((id) => {
    const p = byId.get(id);
    if (!p) throw new UnknownPassengerError([id]);
    return {
      passengerId: id,
      ...cancellationRefund({
        fareMinor: p.fareMinor,
        travelClass: booking.travelClass,
        boardingAt: booking.boardingAt,
        now,
      }),
    };
  });

  const released = await releaseAllocations(tx, {
    bookingId,
    passengerIds: requested,
    reason: 'CANCELLED',
  });
  if (released !== requested.length) {
    throw new Error(
      `booking ${bookingId}: expected ${requested.length} seats to release, found ${released}`,
    );
  }
  await repo.markPassengersCancelled(tx, refunds);

  const remaining = passengers.filter((p) => p.status === 'ACTIVE').length - requested.length;
  const refundMinor = refunds.reduce((sum, r) => sum + r.refundMinor, 0);
  const deductionMinor = refunds.reduce((sum, r) => sum + r.deductionMinor, 0);
  await applyCommand(
    tx,
    booking,
    remaining === 0 ? 'CANCEL_REST' : 'CANCEL_SOME',
    `user:${user.id}`,
    `cancelled ${requested.length} passenger(s)`,
    { passengerIds: requested, refundMinor },
  );
  if (refundMinor > 0) {
    await deps.requestRefund(tx, {
      bookingId,
      amountMinor: refundMinor,
      reason: 'PASSENGER_CANCELLED',
    });
  }
  return {
    booking: requireView(await loadViews(tx, deps, { ids: [bookingId] })),
    cancellation: { passengerIds: requested, refundMinor, deductionMinor },
  };
}

// ───────────── view assembly ─────────────

type OwnedView = BookingView & { userId: string };

async function loadViews(
  db: DbOrTx,
  deps: Pick<BookingDeps, 'refundsFor'>,
  where: { ids?: readonly string[]; pnr?: string; userId?: string },
): Promise<OwnedView[]> {
  const bookings = await repo.findBookings(db, where);
  const ids = bookings.map((b) => b.id);
  const [passengers, seats, refunds] = await Promise.all([
    repo.findPassengers(db, ids),
    seatsForBookings(db, ids),
    deps.refundsFor(db, ids),
  ]);
  const seatOf = new Map(seats.map((s) => [s.passengerId, s]));

  return bookings.map((b) => ({
    id: b.id,
    userId: b.userId,
    pnr: b.pnr,
    status: b.status,
    trainRunId: b.trainRunId,
    trainNumber: b.trainNumber,
    from: b.fromStation,
    to: b.toStation,
    boardingAt: b.boardingAt.toISOString(),
    travelClass: b.travelClass,
    holdExpiresAt: b.holdExpiresAt?.toISOString() ?? null,
    totalMinor: b.totalMinor,
    currency: 'INR' as const,
    version: b.version,
    createdAt: b.createdAt.toISOString(),
    passengers: passengers
      .filter((p) => p.bookingId === b.id)
      .map((p) => {
        const seat = seatOf.get(p.id);
        return {
          id: p.id,
          fullName: p.fullName,
          age: p.age,
          gender: p.gender,
          status: p.status,
          fareMinor: p.fareMinor,
          refundMinor: p.refundMinor,
          seat: seat
            ? { coachCode: seat.coachCode, seatNumber: seat.seatNumber, berthType: seat.berthType }
            : null,
        };
      }),
    refunds: refunds
      .filter((r) => r.bookingId === b.id)
      .map((r) => ({ id: r.id, amountMinor: r.amountMinor, reason: r.reason, status: r.status })),
  }));
}

function stripOwner(owned: OwnedView): BookingView {
  const view: Partial<OwnedView> = { ...owned };
  delete view.userId;
  return view as BookingView;
}

function requireView(views: OwnedView[]): BookingView {
  const [view] = views;
  if (!view) throw new BookingNotFoundError();
  return stripOwner(view);
}

function requireId(id: string | undefined): string {
  if (!id) throw new Error('passenger id missing after insert');
  return id;
}
