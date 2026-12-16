/** Every station in the network uses Indian Standard Time; times are shown in it explicitly. */
export const RAIL_TIME_ZONE = 'Asia/Kolkata';

const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

/** Formats integer paise for display (the only place money becomes a decimal). */
export function formatMoney(amountMinor: number): string {
  return rupees.format(amountMinor / 100);
}

const timeFmt = new Intl.DateTimeFormat('en-IN', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: RAIL_TIME_ZONE,
});
const dateFmt = new Intl.DateTimeFormat('en-IN', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: RAIL_TIME_ZONE,
});

export const formatTime = (iso: string) => timeFmt.format(new Date(iso));
export const formatDate = (iso: string) => dateFmt.format(new Date(iso));

/** The calendar date of an instant in rail time, as YYYY-MM-DD. */
export function railDate(iso: string | number): string {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: RAIL_TIME_ZONE });
}

/** Whole days between two instants' rail-time calendar dates ("+1" for an overnight arrival). */
export function dayOffset(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(railDate(toIso)) - Date.parse(railDate(fromIso))) / 86_400_000);
}

export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** "9:05" style countdown; never negative. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export const CLASS_NAMES: Record<string, string> = {
  '1A': 'First AC',
  '2A': 'AC 2-tier',
  '3A': 'AC 3-tier',
  SL: 'Sleeper',
  CC: 'AC chair car',
  '2S': 'Second sitting',
};

export const BERTH_NAMES: Record<string, string> = {
  LOWER: 'Lower',
  MIDDLE: 'Middle',
  UPPER: 'Upper',
  SIDE_LOWER: 'Side lower',
  SIDE_UPPER: 'Side upper',
  WINDOW: 'Window',
  MIDDLE_SEAT: 'Middle',
  AISLE: 'Aisle',
};

export const STATUS_TEXT: Record<string, string> = {
  HELD: 'Seats held, awaiting payment',
  CONFIRMED: 'Confirmed',
  PARTIALLY_CANCELLED: 'Partly cancelled',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Hold expired',
  ABANDONED: 'Released',
};
