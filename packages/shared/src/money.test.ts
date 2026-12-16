import { describe, expect, it } from 'vitest';
import { money } from './money.js';

describe('money', () => {
  it('accepts non-negative integer minor units', () => {
    expect(money(12_550)).toEqual({ amountMinor: 12_550, currency: 'INR' });
  });

  it.each([-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])('rejects %s', (value) => {
    expect(() => money(value)).toThrow(RangeError);
  });
});
