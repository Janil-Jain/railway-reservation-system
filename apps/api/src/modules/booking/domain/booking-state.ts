import type { BookingStatus } from '@railway/shared';
import { ConflictError } from '../../../platform/errors.js';

/**
 * The booking state machine (booking-invariants.md §3) as data. Every status change goes through
 * nextStatus() and then a conditional UPDATE … WHERE status = <from> (invariant I8).
 */
export const BOOKING_TRANSITIONS = {
  /** Payment succeeded while seats were still held. */
  CONFIRM: { HELD: 'CONFIRMED' },
  /** Hold expired (sweeper). */
  EXPIRE: { HELD: 'EXPIRED' },
  /** User gave up before paying. */
  ABANDON: { HELD: 'ABANDONED' },
  /** Payment arrived after expiry/abandon and seats could be re-allocated (M6). */
  CONFIRM_LATE: { EXPIRED: 'CONFIRMED', ABANDONED: 'CONFIRMED' },
  /** Some, but not all, remaining passengers cancelled (M7). */
  CANCEL_SOME: { CONFIRMED: 'PARTIALLY_CANCELLED', PARTIALLY_CANCELLED: 'PARTIALLY_CANCELLED' },
  /** The last remaining passengers cancelled (M7). */
  CANCEL_REST: { CONFIRMED: 'CANCELLED', PARTIALLY_CANCELLED: 'CANCELLED' },
} as const satisfies Record<string, Partial<Record<BookingStatus, BookingStatus>>>;

export type BookingCommand = keyof typeof BOOKING_TRANSITIONS;

export class InvalidStateTransitionError extends ConflictError {
  constructor(from: BookingStatus, command: BookingCommand) {
    super('INVALID_STATE_TRANSITION', `Cannot ${command.toLowerCase()} a booking that is ${from}`, {
      bookingStatus: from,
    });
  }
}

export function nextStatus(from: BookingStatus, command: BookingCommand): BookingStatus {
  const to = (BOOKING_TRANSITIONS[command] as Partial<Record<BookingStatus, BookingStatus>>)[from];
  if (!to) throw new InvalidStateTransitionError(from, command);
  return to;
}
