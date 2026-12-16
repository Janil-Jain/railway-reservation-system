/**
 * inventory — public API. Seats per train run and (from M4) holds and allocations.
 * The concurrency core: see docs/architecture/booking-invariants.md before changing anything.
 */
import type { CoachInput } from '@railway/shared';
import type { Tx } from '../../platform/db.js';
import { insertRunSeats } from './repository.js';

/** Creates the seats of newly scheduled runs, inside the scheduling transaction. */
export function provisionRunSeats(
  tx: Tx,
  trainRunIds: readonly number[],
  coaches: readonly CoachInput[],
): Promise<void> {
  return insertRunSeats(tx, trainRunIds, coaches);
}
