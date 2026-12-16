import type { BerthType } from '@railway/shared';

export interface FreeSeat {
  runSeatId: number;
  coachCode: string;
  seatNumber: number;
  berthType: BerthType;
}

export interface PassengerRequest {
  passengerId: string;
  berthPreference?: BerthType | undefined;
}

export interface SeatAssignment extends FreeSeat {
  passengerId: string;
}

/**
 * Chooses seats for a group. Pure and deterministic.
 *
 * 1. Prefer a single coach that fits everyone; among those, the window of `n` free seats with the
 *    smallest seat-number spread (people sit together), then the lowest coach code / seat number.
 * 2. If no coach fits the whole group, take the first `n` seats in coach/seat order.
 * 3. Within the chosen seats, satisfy berth preferences greedily; others get the rest in order.
 *
 * Returns null if fewer than `n` seats are free. A partial hold is never produced.
 */
export function selectSeats(
  free: readonly FreeSeat[],
  passengers: readonly PassengerRequest[],
): SeatAssignment[] | null {
  const n = passengers.length;
  if (n === 0 || free.length < n) return null;

  const ordered = [...free].sort(
    (a, b) => a.coachCode.localeCompare(b.coachCode) || a.seatNumber - b.seatNumber,
  );
  const byCoach = new Map<string, FreeSeat[]>();
  for (const s of ordered) {
    const list = byCoach.get(s.coachCode) ?? [];
    list.push(s);
    byCoach.set(s.coachCode, list);
  }

  let chosen: FreeSeat[] | undefined;
  let bestSpread = Number.POSITIVE_INFINITY;
  for (const list of byCoach.values()) {
    for (let i = 0; i + n <= list.length; i++) {
      const window = list.slice(i, i + n);
      const first = window[0];
      const last = window[n - 1];
      if (!first || !last) continue;
      const spread = last.seatNumber - first.seatNumber;
      if (spread < bestSpread) {
        bestSpread = spread;
        chosen = window;
      }
    }
  }
  chosen ??= ordered.slice(0, n);

  return assignPreferences(chosen, passengers);
}

function assignPreferences(
  seats: readonly FreeSeat[],
  passengers: readonly PassengerRequest[],
): SeatAssignment[] {
  const remaining = [...seats];
  const result = new Map<string, SeatAssignment>();

  for (const p of passengers) {
    if (!p.berthPreference) continue;
    const idx = remaining.findIndex((s) => s.berthType === p.berthPreference);
    const [seat] = idx >= 0 ? remaining.splice(idx, 1) : [];
    if (seat) result.set(p.passengerId, { ...seat, passengerId: p.passengerId });
  }
  for (const p of passengers) {
    if (result.has(p.passengerId)) continue;
    const seat = remaining.shift();
    if (!seat) throw new Error('fewer seats than passengers after selection');
    result.set(p.passengerId, { ...seat, passengerId: p.passengerId });
  }
  return passengers.map((p) => {
    const assigned = result.get(p.passengerId);
    if (!assigned) throw new Error(`passenger ${p.passengerId} not assigned`);
    return assigned;
  });
}
