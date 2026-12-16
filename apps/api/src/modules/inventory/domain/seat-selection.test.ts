import { describe, expect, it } from 'vitest';
import { selectSeats, type FreeSeat } from './seat-selection.js';

let nextId = 1;
const seats = (
  coach: string,
  numbers: number[],
  type: FreeSeat['berthType'] = 'LOWER',
): FreeSeat[] =>
  numbers.map((n) => ({ runSeatId: nextId++, coachCode: coach, seatNumber: n, berthType: type }));

describe('selectSeats', () => {
  it('returns null when there are fewer free seats than passengers (never a partial hold)', () => {
    expect(selectSeats(seats('B1', [1]), [{ passengerId: 'a' }, { passengerId: 'b' }])).toBeNull();
  });

  it('keeps a group in one coach when any coach can fit everyone', () => {
    const free = [...seats('B1', [1, 9]), ...seats('B2', [3, 4, 5])];
    const picked = selectSeats(free, [
      { passengerId: 'a' },
      { passengerId: 'b' },
      { passengerId: 'c' },
    ]);
    expect(picked!.map((p) => p.coachCode)).toEqual(['B2', 'B2', 'B2']);
  });

  it('prefers the tightest run of seat numbers within a coach', () => {
    const free = seats('B1', [1, 10, 11, 30]);
    const picked = selectSeats(free, [{ passengerId: 'a' }, { passengerId: 'b' }]);
    expect(picked!.map((p) => p.seatNumber)).toEqual([10, 11]);
  });

  it('splits across coaches only when no single coach fits', () => {
    const free = [...seats('B1', [1, 2]), ...seats('B2', [7])];
    const picked = selectSeats(free, [
      { passengerId: 'a' },
      { passengerId: 'b' },
      { passengerId: 'c' },
    ]);
    expect(picked).toHaveLength(3);
    expect(new Set(picked!.map((p) => p.runSeatId)).size).toBe(3);
  });

  it('honours berth preferences when the chosen window allows it', () => {
    const free = [
      ...seats('B1', [1], 'LOWER'),
      ...seats('B1', [2], 'MIDDLE'),
      ...seats('B1', [3], 'UPPER'),
    ];
    const picked = selectSeats(free, [
      { passengerId: 'a', berthPreference: 'UPPER' },
      { passengerId: 'b', berthPreference: 'LOWER' },
      { passengerId: 'c' },
    ]);
    expect(picked!.find((p) => p.passengerId === 'a')!.berthType).toBe('UPPER');
    expect(picked!.find((p) => p.passengerId === 'b')!.berthType).toBe('LOWER');
    expect(picked!.find((p) => p.passengerId === 'c')!.berthType).toBe('MIDDLE');
  });

  it('still allocates when a preference cannot be met', () => {
    const picked = selectSeats(seats('B1', [5], 'UPPER'), [
      { passengerId: 'a', berthPreference: 'LOWER' },
    ]);
    expect(picked).toEqual([expect.objectContaining({ passengerId: 'a', berthType: 'UPPER' })]);
  });

  it('is deterministic for the same input', () => {
    const free = [...seats('B1', [4, 2, 3]), ...seats('B2', [1, 2, 3])];
    const pax = [{ passengerId: 'a' }, { passengerId: 'b' }];
    expect(selectSeats(free, pax)).toEqual(selectSeats([...free].reverse(), pax));
  });
});
