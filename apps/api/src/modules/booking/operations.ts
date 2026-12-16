import type { BookingStatus } from '@railway/shared';
import type { Db } from '../../platform/db.js';
import type { EventHandler } from '../../platform/events.js';
import type { PeriodicTask } from '../../platform/periodic.js';
import { withTransaction } from '../../platform/tx.js';
import { releaseAllocations } from '../inventory/index.js';
import * as repo from './repository.js';
import { applyCommand, type BookingDeps } from './service.js';

const ACTOR = 'system:run-cancellation';

/**
 * Cancels one booking of a cancelled train run, in its own transaction (one booking per
 * transaction, like the hold sweeper, so no lock cycle can form). Idempotent:
 *  - HELD → ABANDONED, seats released (a payment arriving later is refunded: the run is no
 *    longer bookable, so the late-payment path refunds);
 *  - CONFIRMED / PARTIALLY_CANCELLED → every remaining passenger cancelled with a FULL refund,
 *    booking CANCELLED, one RUN_CANCELLED refund for the total.
 * Returns whether anything changed.
 */
export async function cancelBookingForRun(
  db: Db,
  deps: Pick<BookingDeps, 'requestRefund'>,
  bookingId: string,
): Promise<boolean> {
  return withTransaction(db, async (tx) => {
    const booking = await repo.lockBooking(tx, bookingId);
    if (!booking) return false;
    if (booking.status === 'HELD') {
      await applyCommand(tx, booking, 'ABANDON', ACTOR, 'train run cancelled');
      await releaseAllocations(tx, { bookingId, reason: 'RUN_CANCELLED' });
      return true;
    }
    if (!CONFIRMED_LIKE.has(booking.status)) return false;

    const active = (await repo.findPassengers(tx, [bookingId])).filter((p) => p.status === 'ACTIVE');
    await releaseAllocations(tx, { bookingId, passengerIds: active.map((p) => p.id), reason: 'RUN_CANCELLED' });
    await repo.markPassengersCancelled(
      tx,
      active.map((p) => ({ passengerId: p.id, refundMinor: p.fareMinor })),
    );
    const refundMinor = active.reduce((sum, p) => sum + p.fareMinor, 0);
    await applyCommand(tx, booking, 'CANCEL_REST', ACTOR, 'train run cancelled', {
      passengerIds: active.map((p) => p.id),
      refundMinor,
    });
    if (refundMinor > 0) {
      await deps.requestRefund(tx, { bookingId, amountMinor: refundMinor, reason: 'RUN_CANCELLED' });
    }
    return true;
  });
}

const CONFIRMED_LIKE: ReadonlySet<BookingStatus> = new Set(['CONFIRMED', 'PARTIALLY_CANCELLED']);

export async function cancelBookingsForRun(
  db: Db,
  deps: Pick<BookingDeps, 'requestRefund'>,
  trainRunId: number,
): Promise<number> {
  let changed = 0;
  for (const id of await repo.findActiveBookingIdsForRun(db, trainRunId)) {
    if (await cancelBookingForRun(db, deps, id)) changed++;
  }
  return changed;
}

/** Port implemented by catalog: runs cancelled recently (the backstop's work list). */
export type CancelledRunsLookup = (db: Db) => Promise<number[]>;

/**
 * Fast path: react to TrainRunCancelled. The work runs in per-booking transactions (not the
 * handler's), which is safe because cancelBookingForRun is idempotent.
 */
export function bookingEventHandlers(db: Db, deps: Pick<BookingDeps, 'requestRefund'>): EventHandler[] {
  return [
    {
      consumer: 'booking.run-cancellation',
      eventTypes: ['TrainRunCancelled'],
      handle: async (_tx, event) => {
        const { trainRunId } = event.payload as { trainRunId: number };
        await cancelBookingsForRun(db, deps, trainRunId);
      },
    },
  ];
}

/** Guarantee: event delivery is never the only path (booking-invariants.md §9). */
export function runCancellationBackstop(
  db: Db,
  deps: Pick<BookingDeps, 'requestRefund'>,
  cancelledRuns: CancelledRunsLookup,
): PeriodicTask {
  return {
    name: 'run-cancellation-backstop',
    everyMs: 60_000,
    run: async () => {
      let changed = 0;
      for (const runId of await cancelledRuns(db)) changed += await cancelBookingsForRun(db, deps, runId);
      return changed;
    },
  };
}

export interface BookingSummary {
  id: string;
  userId: string;
  pnr: string;
  status: BookingStatus;
  trainNumber: string;
  fromStation: string;
  toStation: string;
  boardingAt: Date;
  totalMinor: number;
}

/** For notifications and support tooling. */
export function bookingSummary(db: Db, bookingId: string): Promise<BookingSummary | undefined> {
  return repo.findSummary(db, bookingId);
}

export async function bookingMetrics(db: Db) {
  const [byStatus, overdue] = await Promise.all([repo.countsByStatus(db), repo.countOverdueHolds(db)]);
  return [
    ...byStatus.map((r) => ({ name: 'bookings', labels: { status: r.status }, value: r.n })),
    { name: 'holds_overdue', labels: {}, value: overdue },
  ];
}
