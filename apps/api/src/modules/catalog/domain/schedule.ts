/** Max days one scheduling request may span (keeps a single transaction small). */
export const MAX_SCHEDULE_DAYS = 366;

const DAY_MS = 86_400_000;

function parseIsoDate(date: string): number {
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(ms)) throw new RangeError(`Invalid date ${date}`);
  return ms;
}

/** 1 = Monday … 7 = Sunday, for a calendar date (no time zone involved). */
export function isoWeekday(date: string): number {
  const d = new Date(parseIsoDate(date)).getUTCDay();
  return d === 0 ? 7 : d;
}

/** Calendar dates in [from, to] on which a train with `runsOn` weekdays departs its origin. */
export function serviceDates(from: string, to: string, runsOn: readonly number[]): string[] {
  const start = parseIsoDate(from);
  const end = parseIsoDate(to);
  if (end < start) throw new RangeError('toDate is before fromDate');
  if ((end - start) / DAY_MS + 1 > MAX_SCHEDULE_DAYS) {
    throw new RangeError(`At most ${MAX_SCHEDULE_DAYS} days per request`);
  }
  const dates: string[] = [];
  for (let ms = start; ms <= end; ms += DAY_MS) {
    const date = new Date(ms).toISOString().slice(0, 10);
    if (runsOn.includes(isoWeekday(date))) dates.push(date);
  }
  return dates;
}

/** Fare for a journey of `distanceKm`. Integer arithmetic only (invariant: money in minor units). */
export function fareMinor(
  rule: { baseMinor: number; perKmMinor: number },
  distanceKm: number,
): number {
  if (!Number.isInteger(distanceKm) || distanceKm <= 0) {
    throw new RangeError(`Journey distance must be a positive integer, got ${distanceKm}`);
  }
  const fare = rule.baseMinor + rule.perKmMinor * distanceKm;
  if (!Number.isSafeInteger(fare)) throw new RangeError('Fare overflow');
  return fare;
}
