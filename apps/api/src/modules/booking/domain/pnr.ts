import { randomInt } from 'node:crypto';

/**
 * A 10-digit PNR from a CSPRNG (not guessable from neighbours). Uniqueness is enforced by the
 * database; callers retry on the rare collision.
 */
export function generatePnr(): string {
  return String(randomInt(1_000_000_000, 10_000_000_000));
}
