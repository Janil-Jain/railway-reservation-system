import { describe, expect, it } from 'vitest';
import { CreateStationRequest, standardBerths } from './catalog.js';

describe('catalog contracts', () => {
  it('normalizes station codes and validates time zones', () => {
    expect(CreateStationRequest.parse({ code: ' ndls ', name: 'New Delhi' })).toEqual({
      code: 'NDLS',
      name: 'New Delhi',
      timezone: 'Asia/Kolkata',
    });
    expect(CreateStationRequest.safeParse({ code: 'X', name: 'n' }).success).toBe(false);
    expect(
      CreateStationRequest.safeParse({ code: 'ABC', name: 'n', timezone: 'Mars/Base' }).success,
    ).toBe(false);
  });

  it('generates the standard 3A bay pattern', () => {
    const berths = standardBerths('3A');
    expect(berths).toHaveLength(64);
    expect(berths.slice(0, 8).map((b) => b.type)).toEqual([
      'LOWER',
      'MIDDLE',
      'UPPER',
      'LOWER',
      'MIDDLE',
      'UPPER',
      'SIDE_LOWER',
      'SIDE_UPPER',
    ]);
    expect(berths[63]).toEqual({ number: 64, type: 'SIDE_UPPER' });
  });
});
