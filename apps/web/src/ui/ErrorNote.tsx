import { ApiError } from '../lib/api.js';

/** Plain-language explanations for the API's stable error codes. */
const MESSAGES: Record<string, (e: ApiError) => string> = {
  SEATS_UNAVAILABLE: (e) =>
    `Not enough seats left in this class for this journey (${String(typeof e.extra.available === 'number' ? e.extra.available : 0)} available). Remove passengers or choose another class.`,
  BOOKING_CLOSED: () => 'Booking for this train is not open, or it has already left.',
  HOLD_EXPIRED: () => 'Your seat hold ran out, so the seats were released. Search again to book.',
  INVALID_CREDENTIALS: () => 'That email and password do not match an account.',
  EMAIL_TAKEN: () => 'An account already uses this email. Sign in instead.',
  RATE_LIMITED: (e) =>
    `Too many attempts. Try again in ${String(Math.ceil(Number(e.extra.retryAfterSeconds ?? 60) / 60))} minutes.`,
  PAYMENT_PROVIDER_UNAVAILABLE: () =>
    'The payment service did not respond. Try again; you will not be charged twice.',
  ALREADY_DEPARTED: () =>
    'The train has left the boarding station, so it can no longer be cancelled.',
  PASSENGER_NOT_ACTIVE: () => 'That passenger is already cancelled.',
  VALIDATION_FAILED: () => 'Some details are missing or invalid. Check the highlighted fields.',
  NETWORK_ERROR: (e) => e.message,
};

export function describeError(error: unknown): string {
  if (error instanceof ApiError) return (MESSAGES[error.code] ?? ((e) => e.message))(error);
  return 'Something went wrong. Try again.';
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p className="note error" role="alert">
      {describeError(error)}
    </p>
  );
}
