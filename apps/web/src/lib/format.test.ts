import { describe, expect, it } from 'vitest';
import {
  dayOffset,
  formatCountdown,
  formatDuration,
  formatMoney,
  formatTime,
  railDate,
} from './format.js';

describe('format', () => {
  it('formats paise as rupees with Indian digit grouping', () => {
    expect(formatMoney(153_120)).toBe('₹1,531.20');
    expect(formatMoney(12_345_678_00)).toBe('₹1,23,45,678.00');
  });

  it('shows times and dates in Indian Standard Time regardless of the device zone', () => {
    expect(formatTime('2027-01-10T14:35:00Z')).toBe('20:05');
    expect(railDate('2027-01-10T19:30:00Z')).toBe('2027-01-11'); // 01:00 IST next day
  });

  it('counts calendar days between departure and arrival in rail time', () => {
    expect(dayOffset('2027-01-10T14:35:00Z', '2027-01-11T00:45:00Z')).toBe(1);
    expect(dayOffset('2027-01-10T01:00:00Z', '2027-01-10T06:00:00Z')).toBe(0);
  });

  it('formats durations and countdowns', () => {
    expect(formatDuration(610)).toBe('10h 10m');
    expect(formatDuration(45)).toBe('45m');
    expect(formatDuration(120)).toBe('2h');
    expect(formatCountdown(541_200)).toBe('9:02');
    expect(formatCountdown(-5)).toBe('0:00');
  });
});
