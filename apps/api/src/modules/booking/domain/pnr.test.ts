import { describe, expect, it } from 'vitest';
import { generatePnr } from './pnr.js';

describe('generatePnr', () => {
  it('produces 10 digits, never starting with 0, and varies', () => {
    const pnrs = Array.from({ length: 1000 }, generatePnr);
    for (const p of pnrs) expect(p).toMatch(/^[1-9][0-9]{9}$/);
    expect(new Set(pnrs).size).toBeGreaterThan(990);
  });
});
