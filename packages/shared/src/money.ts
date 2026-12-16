/**
 * Money is always an integer count of minor units (paise for INR).
 * Never use floating point for amounts.
 */
export type Currency = 'INR';

export interface Money {
  readonly amountMinor: number;
  readonly currency: Currency;
}

export function money(amountMinor: number, currency: Currency = 'INR'): Money {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
    throw new RangeError(`Invalid money amount: ${amountMinor}`);
  }
  return { amountMinor, currency };
}
