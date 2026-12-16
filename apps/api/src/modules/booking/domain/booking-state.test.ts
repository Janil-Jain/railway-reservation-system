import { BookingStatus } from '@railway/shared';
import { describe, expect, it } from 'vitest';
import { BOOKING_TRANSITIONS, nextStatus, type BookingCommand } from './booking-state.js';

const ALLOWED: [BookingStatus, BookingCommand, BookingStatus][] = [
  ['HELD', 'CONFIRM', 'CONFIRMED'],
  ['HELD', 'EXPIRE', 'EXPIRED'],
  ['HELD', 'ABANDON', 'ABANDONED'],
  ['CONFIRMED', 'CANCEL_SOME', 'PARTIALLY_CANCELLED'],
  ['CONFIRMED', 'CANCEL_REST', 'CANCELLED'],
  ['PARTIALLY_CANCELLED', 'CANCEL_SOME', 'PARTIALLY_CANCELLED'],
  ['PARTIALLY_CANCELLED', 'CANCEL_REST', 'CANCELLED'],
  ['EXPIRED', 'CONFIRM_LATE', 'CONFIRMED'],
  ['ABANDONED', 'CONFIRM_LATE', 'CONFIRMED'],
];

describe('booking state machine', () => {
  it.each(ALLOWED)('%s --%s--> %s', (from, cmd, to) => {
    expect(nextStatus(from, cmd)).toBe(to);
  });

  it('rejects every other combination (exhaustive)', () => {
    const commands = Object.keys(BOOKING_TRANSITIONS) as BookingCommand[];
    for (const from of BookingStatus.options) {
      for (const cmd of commands) {
        if (ALLOWED.some(([f, c]) => f === from && c === cmd)) continue;
        expect(() => nextStatus(from, cmd), `${from} --${cmd}-->`).toThrow(
          expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' }),
        );
      }
    }
  });

  it('has terminal states with no way back except a late confirmation', () => {
    expect(() => nextStatus('CANCELLED', 'CONFIRM')).toThrow();
    expect(() => nextStatus('CONFIRMED', 'EXPIRE')).toThrow();
  });
});
