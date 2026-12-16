import type { TravelClass } from '@railway/shared';

/** Minimum cancellation charge per passenger, by class (minor units, INR). */
export const FLAT_CHARGE_MINOR: Readonly<Record<TravelClass, number>> = {
  '1A': 24_000,
  '2A': 20_000,
  '3A': 18_000,
  SL: 12_000,
  CC: 18_000,
  '2S': 6_000,
};

export type CancellationRule = 'FLAT' | 'QUARTER' | 'HALF' | 'NO_REFUND';

export interface CancellationRefund {
  refundMinor: number;
  deductionMinor: number;
  rule: CancellationRule;
}

const HOUR_MS = 3_600_000;

/**
 * Refund for cancelling one passenger. Pure: `now` comes from the database clock (invariant I9).
 *
 *   ≥ 48 h before boarding  → flat per-class charge
 *   ≥ 12 h                  → 25 % of the fare (at least the flat charge)
 *   ≥  4 h                  → 50 % of the fare (at least the flat charge)
 *   <  4 h                  → no refund (the seat is still released)
 *   at/after boarding       → not cancellable (RangeError)
 *
 * Deductions round up to the next paisa and never exceed the fare.
 */
export function cancellationRefund(input: {
  fareMinor: number;
  travelClass: TravelClass;
  boardingAt: Date;
  now: Date;
}): CancellationRefund {
  const { fareMinor } = input;
  if (!Number.isSafeInteger(fareMinor) || fareMinor < 0)
    throw new RangeError(`Invalid fare ${fareMinor}`);
  const hoursLeft = (input.boardingAt.getTime() - input.now.getTime()) / HOUR_MS;
  if (hoursLeft <= 0) throw new RangeError('The train has already left the boarding station');

  const flat = FLAT_CHARGE_MINOR[input.travelClass];
  const percentOf = (pct: number) => Math.ceil((fareMinor * pct) / 100);

  let rule: CancellationRule;
  let deduction: number;
  if (hoursLeft >= 48) {
    rule = 'FLAT';
    deduction = flat;
  } else if (hoursLeft >= 12) {
    rule = 'QUARTER';
    deduction = Math.max(flat, percentOf(25));
  } else if (hoursLeft >= 4) {
    rule = 'HALF';
    deduction = Math.max(flat, percentOf(50));
  } else {
    rule = 'NO_REFUND';
    deduction = fareMinor;
  }
  deduction = Math.min(deduction, fareMinor);
  return { refundMinor: fareMinor - deduction, deductionMinor: deduction, rule };
}
