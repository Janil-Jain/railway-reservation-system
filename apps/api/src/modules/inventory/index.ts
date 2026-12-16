/**
 * inventory — public API. Seats per train run, holds and allocations.
 * The concurrency core: read docs/architecture/booking-invariants.md before changing anything.
 */
import type { CoachInput } from '@railway/shared';
import type { Tx } from '../../platform/db.js';
import { insertRunSeats } from './repository.js';

export type { PassengerRequest } from './domain/seat-selection.js';
export { SeatsUnavailableError } from './errors.js';
export type { AvailabilityQuery } from './repository.js';
export type { ReleaseReason } from './schema.js';
export {
  availableSeats,
  confirmAllocations,
  holdSeats,
  releaseAllocations,
  seatsForBookings,
  type SeatOfPassenger,
  type Availability,
  type HeldSeat,
  type HoldRequest,
} from './service.js';

/** Creates the seats of newly scheduled runs, inside the scheduling transaction. */
export function provisionRunSeats(
  tx: Tx,
  trainRunIds: readonly number[],
  coaches: readonly CoachInput[],
): Promise<void> {
  return insertRunSeats(tx, trainRunIds, coaches);
}
