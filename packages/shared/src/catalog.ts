import { z } from 'zod';

export const StationCode = z
  .string()
  .trim()
  .toUpperCase()
  .pipe(z.string().regex(/^[A-Z]{2,5}$/, 'Station code is 2–5 letters'));

export const TrainNumber = z.string().regex(/^[0-9]{5}$/, 'Train number is 5 digits');

export const TravelClass = z.enum(['1A', '2A', '3A', 'SL', 'CC', '2S']);
export type TravelClass = z.infer<typeof TravelClass>;

export const BerthType = z.enum([
  'LOWER',
  'MIDDLE',
  'UPPER',
  'SIDE_LOWER',
  'SIDE_UPPER',
  'WINDOW',
  'MIDDLE_SEAT',
  'AISLE',
]);
export type BerthType = z.infer<typeof BerthType>;

export const IsoDate = z.iso.date();

const TimeZone = z.string().refine((tz) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, 'Unknown IANA time zone');

// ───────────── admin: definitions ─────────────

export const CreateStationRequest = z.object({
  code: StationCode,
  name: z.string().trim().min(1).max(100),
  timezone: TimeZone.default('Asia/Kolkata'),
});
export type CreateStationRequest = z.infer<typeof CreateStationRequest>;

export const Station = z.object({ code: z.string(), name: z.string(), timezone: z.string() });
export type Station = z.infer<typeof Station>;

const Minutes = z
  .number()
  .int()
  .min(0)
  .max(7 * 24 * 60);

export const StopInput = z.object({
  stationCode: StationCode,
  /** Minutes after origin departure. Null at the origin. */
  arrivalOffsetMin: Minutes.nullable(),
  /** Minutes after origin departure. Null at the destination. */
  departureOffsetMin: Minutes.nullable(),
  distanceKm: z.number().int().min(0).max(10_000),
});
export type StopInput = z.infer<typeof StopInput>;

export const CoachInput = z.object({
  coachCode: z.string().regex(/^[A-Z]{1,2}[0-9]{1,2}$/, 'Coach code like B1 or S12'),
  travelClass: TravelClass,
  berths: z
    .array(z.object({ number: z.number().int().min(1).max(200), type: BerthType }))
    .min(1)
    .max(200),
});
export type CoachInput = z.infer<typeof CoachInput>;

export const FareInput = z.object({
  travelClass: TravelClass,
  baseMinor: z.number().int().min(0).max(10_000_000),
  perKmMinor: z.number().int().min(0).max(100_000),
});
export type FareInput = z.infer<typeof FareInput>;

export const CreateTrainRequest = z.object({
  number: TrainNumber,
  name: z.string().trim().min(1).max(100),
  /** Local time at the origin station, HH:MM (24h). */
  departureTime: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'HH:MM, 24-hour'),
  /** ISO weekdays the train leaves its origin: 1 = Monday … 7 = Sunday. */
  runsOn: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  stops: z.array(StopInput).min(2).max(150),
  coaches: z.array(CoachInput).min(1).max(30),
  fares: z.array(FareInput).min(1),
});
export type CreateTrainRequest = z.infer<typeof CreateTrainRequest>;

export const ScheduleRunsRequest = z.object({ fromDate: IsoDate, toDate: IsoDate });
export type ScheduleRunsRequest = z.infer<typeof ScheduleRunsRequest>;

export const ScheduleRunsResponse = z.object({
  created: z.array(z.object({ trainRunId: z.number(), serviceDate: IsoDate })),
});
export type ScheduleRunsResponse = z.infer<typeof ScheduleRunsResponse>;

// ───────────── public: search ─────────────

export const SearchQuery = z.object({ from: StationCode, to: StationCode, date: IsoDate });
export type SearchQuery = z.infer<typeof SearchQuery>;

export const ClassFare = z.object({
  travelClass: TravelClass,
  fareMinor: z.number().int(),
  currency: z.literal('INR'),
  /** Free seats for this segment when searched. Indicative: the hold is authoritative. */
  available: z.number().int().min(0),
});

export const SearchResult = z.object({
  trainRunId: z.number(),
  trainNumber: z.string(),
  trainName: z.string(),
  from: z.object({
    code: z.string(),
    name: z.string(),
    stopSeq: z.number(),
    departsAt: z.iso.datetime(),
  }),
  to: z.object({
    code: z.string(),
    name: z.string(),
    stopSeq: z.number(),
    arrivesAt: z.iso.datetime(),
  }),
  durationMinutes: z.number().int(),
  distanceKm: z.number().int(),
  /** Booking window is open and the train has not left the boarding station. */
  bookable: z.boolean(),
  classes: z.array(ClassFare),
});
export type SearchResult = z.infer<typeof SearchResult>;

export const SearchResponse = z.object({ results: z.array(SearchResult) });
export type SearchResponse = z.infer<typeof SearchResponse>;

// ───────────── layouts ─────────────

const BAY_PATTERNS: Record<TravelClass, readonly BerthType[]> = {
  '1A': ['LOWER', 'UPPER'],
  '2A': ['LOWER', 'UPPER', 'LOWER', 'UPPER', 'SIDE_LOWER', 'SIDE_UPPER'],
  '3A': ['LOWER', 'MIDDLE', 'UPPER', 'LOWER', 'MIDDLE', 'UPPER', 'SIDE_LOWER', 'SIDE_UPPER'],
  SL: ['LOWER', 'MIDDLE', 'UPPER', 'LOWER', 'MIDDLE', 'UPPER', 'SIDE_LOWER', 'SIDE_UPPER'],
  CC: ['WINDOW', 'MIDDLE_SEAT', 'AISLE', 'AISLE', 'WINDOW'],
  '2S': ['WINDOW', 'MIDDLE_SEAT', 'AISLE', 'AISLE', 'MIDDLE_SEAT', 'WINDOW'],
};

export const STANDARD_COACH_CAPACITY: Record<TravelClass, number> = {
  '1A': 24,
  '2A': 48,
  '3A': 64,
  SL: 72,
  CC: 75,
  '2S': 108,
};

/** Conventional berth numbering for a class: numbers 1..count following the bay pattern. */
export function standardBerths(
  travelClass: TravelClass,
  count: number = STANDARD_COACH_CAPACITY[travelClass],
): CoachInput['berths'] {
  const pattern = BAY_PATTERNS[travelClass];
  return Array.from({ length: count }, (_, i) => {
    const type = pattern[i % pattern.length];
    if (type === undefined) throw new Error(`no bay pattern for ${travelClass}`);
    return { number: i + 1, type };
  });
}
