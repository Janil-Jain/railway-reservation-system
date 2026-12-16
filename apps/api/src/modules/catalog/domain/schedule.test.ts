import { describe, expect, it } from 'vitest';
import { fareMinor, isoWeekday, serviceDates } from './schedule.js';

describe('serviceDates', () => {
  it('returns only the days the train runs, inclusive of both ends', () => {
    // 2027-01-04 is a Monday.
    expect(serviceDates('2027-01-04', '2027-01-12', [1, 3])).toEqual([
      '2027-01-04',
      '2027-01-06',
      '2027-01-11',
    ]);
  });

  it('handles month and leap-year boundaries', () => {
    expect(serviceDates('2028-02-28', '2028-03-01', [1, 2, 3, 4, 5, 6, 7])).toEqual([
      '2028-02-28',
      '2028-02-29',
      '2028-03-01',
    ]);
  });

  it('rejects inverted and over-long ranges', () => {
    expect(() => serviceDates('2027-01-10', '2027-01-09', [1])).toThrow(RangeError);
    expect(() => serviceDates('2027-01-01', '2028-01-02', [1])).toThrow(RangeError);
  });

  it('computes ISO weekdays', () => {
    expect(isoWeekday('2027-01-03')).toBe(7); // Sunday
    expect(isoWeekday('2027-01-04')).toBe(1); // Monday
  });
});

describe('fareMinor', () => {
  it('is base plus per-km times distance, in integer minor units', () => {
    expect(fareMinor({ baseMinor: 5000, perKmMinor: 150 }, 400)).toBe(65_000);
  });

  it('rejects non-positive journeys', () => {
    expect(() => fareMinor({ baseMinor: 1, perKmMinor: 1 }, 0)).toThrow(RangeError);
  });
});
