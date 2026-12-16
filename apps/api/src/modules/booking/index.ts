/**
 * booking — public API. Booking lifecycle, PNRs, passengers, audit trail.
 * Payments (M6) and cancellations (M7) drive transitions through applyCommand.
 */
import type { Db } from '../../platform/db.js';
import type { PeriodicTask } from '../../platform/periodic.js';
import { expireHeldBookings } from './service.js';

export { InvalidStateTransitionError } from './domain/booking-state.js';
export { bookingRoutes, type BookingRouteDeps } from './routes.js';
export {
  confirmHeldBooking,
  lockBookingForPayment,
  reallocateAndConfirm,
  type PayableBooking,
  type ReallocationResult,
} from './payment-support.js';
export { BookingNotFoundError } from './errors.js';
export {
  bookingEventHandlers,
  bookingMetrics,
  bookingSummary,
  cancelBookingForRun,
  cancelBookingsForRun,
  runCancellationBackstop,
  type BookingSummary,
  type CancelledRunsLookup,
} from './operations.js';
export {
  expireHeldBookings,
  type BookingDeps,
  type RefundRequester,
  type RefundsLookup,
} from './service.js';

/** Hold-expiry sweeper: drains overdue holds in batches every 15 s. */
export function bookingTasks(db: Db): PeriodicTask[] {
  return [
    {
      name: 'booking-hold-expiry',
      everyMs: 15_000,
      run: async () => {
        let total = 0;
        for (;;) {
          const n = await expireHeldBookings(db);
          total += n;
          if (n < 100) return total;
        }
      },
    },
  ];
}
