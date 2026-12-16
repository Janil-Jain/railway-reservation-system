import { describe, expect, it } from 'vitest';
import { cancellationRefund, FLAT_CHARGE_MINOR } from './cancellation-policy.js';

const HOUR = 3_600_000;
const boarding = new Date('2027-01-10T12:00:00Z');
const at = (hoursBefore: number) => new Date(boarding.getTime() - hoursBefore * HOUR);

describe('cancellationRefund', () => {
  it.each([
    // [hours before departure, fare, class, expected deduction, rule]
    [72, 80_000, '3A', FLAT_CHARGE_MINOR['3A'], 'FLAT'],
    [48, 80_000, '3A', FLAT_CHARGE_MINOR['3A'], 'FLAT'], // boundary: exactly 48 h is still flat
    [47.99, 80_000, '3A', 20_000, 'QUARTER'],
    [12, 80_000, '3A', 20_000, 'QUARTER'], // boundary: exactly 12 h is still 25 %
    [11.99, 80_000, '3A', 40_000, 'HALF'],
    [4, 80_000, '3A', 40_000, 'HALF'], // boundary: exactly 4 h is still 50 %
    [3.99, 80_000, '3A', 80_000, 'NO_REFUND'],
  ] as const)('%s h before: deducts %s of %s (%s)', (h, fare, cls, deduction, rule) => {
    expect(
      cancellationRefund({ fareMinor: fare, travelClass: cls, boardingAt: boarding, now: at(h) }),
    ).toEqual({
      refundMinor: fare - deduction,
      deductionMinor: deduction,
      rule,
    });
  });

  it('never deducts less than the flat charge, even when the percentage is smaller', () => {
    // 25 % of 60 000 = 15 000, below the 1A flat charge of 24 000.
    const r = cancellationRefund({
      fareMinor: 60_000,
      travelClass: '1A',
      boardingAt: boarding,
      now: at(24),
    });
    expect(r).toEqual({
      refundMinor: 36_000,
      deductionMinor: FLAT_CHARGE_MINOR['1A'],
      rule: 'QUARTER',
    });
  });

  it('never deducts more than the fare (cheap tickets refund 0, not negative)', () => {
    const r = cancellationRefund({
      fareMinor: 5_000,
      travelClass: '1A',
      boardingAt: boarding,
      now: at(100),
    });
    expect(r).toEqual({ refundMinor: 0, deductionMinor: 5_000, rule: 'FLAT' });
  });

  it('rounds percentage deductions up to the next paisa', () => {
    const r = cancellationRefund({
      fareMinor: 80_001,
      travelClass: '2S',
      boardingAt: boarding,
      now: at(6),
    });
    expect(r.deductionMinor).toBe(40_001); // ceil(80 001 / 2)
  });

  it('refuses once the train has left the boarding station', () => {
    expect(() =>
      cancellationRefund({ fareMinor: 1, travelClass: 'SL', boardingAt: boarding, now: boarding }),
    ).toThrow(RangeError);
  });

  it('only ever returns integer minor units', () => {
    for (let fare = 1; fare < 2_000; fare += 37) {
      const r = cancellationRefund({
        fareMinor: fare,
        travelClass: 'CC',
        boardingAt: boarding,
        now: at(13),
      });
      expect(Number.isInteger(r.refundMinor) && r.refundMinor >= 0).toBe(true);
      expect(r.refundMinor + r.deductionMinor).toBe(fare);
    }
  });
});
