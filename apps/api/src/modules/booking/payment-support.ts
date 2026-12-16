import type { BerthType, BookingStatus } from '@railway/shared';
import type { Db, Tx } from '../../platform/db.js';
import { withTransaction } from '../../platform/tx.js';
import { resolveJourney } from '../catalog/index.js';
import { confirmAllocations, holdSeats, SeatsUnavailableError } from '../inventory/index.js';
import * as repo from './repository.js';
import { applyCommand } from './service.js';

/**
 * The booking side of payment settlement (used by the payments module). Every function expects the
 * lock order: [advisory alloc lock →] booking → allocations → (caller's) payment intent.
 */

export interface PayableBooking {
  id: string;
  userId: string;
  status: BookingStatus;
  totalMinor: number;
  currency: string;
  /** The hold has not expired yet (database clock). */
  holdLive: boolean;
}

export function lockBookingForPayment(
  tx: Tx,
  bookingId: string,
): Promise<PayableBooking | undefined> {
  return repo.lockForPayment(tx, bookingId);
}

/**
 * Confirms a HELD booking the caller has locked, if all of its seat holds are still in place.
 * The hold's expiry alone does not prevent this: only a release does (state, not clock).
 */
export async function confirmHeldBooking(
  tx: Tx,
  bookingId: string,
  actor: string,
): Promise<'CONFIRMED' | 'SEATS_RELEASED' | 'NOT_HELD'> {
  const booking = await repo.lockBooking(tx, bookingId); // already ours; re-read current status
  if (booking?.status !== 'HELD') return 'NOT_HELD';
  const active = (await repo.findPassengers(tx, [bookingId])).filter((p) => p.status === 'ACTIVE');
  if (!(await confirmAllocations(tx, bookingId, active.length))) return 'SEATS_RELEASED';
  await applyCommand(tx, booking, 'CONFIRM', actor);
  return 'CONFIRMED';
}

export type ReallocationResult = 'CONFIRMED' | 'NO_SEATS' | 'NOT_BOOKABLE' | 'NOT_APPLICABLE';

class Abort extends Error {
  constructor(readonly result: ReallocationResult) {
    super(result);
  }
}

/**
 * Late payment: the hold lapsed (released lazily, expired, or abandoned) but the money arrived.
 * In ONE transaction: take the allocation lock (inside holdSeats) BEFORE locking the booking,
 * re-hold seats for the same journey, confirm, and let the caller record that the payment was
 * applied (`inSameTx`). On any other outcome nothing is changed.
 */
export async function reallocateAndConfirm(
  db: Db,
  input: { bookingId: string; actor: string; holdTtlSeconds: number },
  inSameTx: (tx: Tx) => Promise<void>,
): Promise<ReallocationResult> {
  try {
    return await withTransaction(db, async (tx) => {
      const b = await repo.findBookingForReallocation(tx, input.bookingId);
      if (!b || !LATE_CONFIRMABLE.has(b.status)) throw new Abort('NOT_APPLICABLE');

      const journey = await resolveJourney(tx, {
        trainRunId: b.trainRunId,
        fromStation: b.fromStation,
        toStation: b.toStation,
        travelClass: b.travelClass,
      });
      if (!journey.bookable) throw new Abort('NOT_BOOKABLE');

      const passengers = (await repo.findPassengers(tx, [b.id])).filter(
        (p) => p.status === 'ACTIVE',
      );
      try {
        await holdSeats(tx, {
          trainRunId: b.trainRunId,
          travelClass: b.travelClass,
          fromStopSeq: b.fromStopSeq,
          toStopSeq: b.toStopSeq,
          bookingId: b.id,
          passengers: passengers.map((p) => ({
            passengerId: p.id,
            berthPreference: (p.berthPreference ?? undefined) as BerthType | undefined,
          })),
          holdTtlSeconds: input.holdTtlSeconds,
        });
      } catch (err) {
        if (err instanceof SeatsUnavailableError) throw new Abort('NO_SEATS');
        throw err;
      }

      const locked = await repo.lockBooking(tx, b.id);
      if (!locked || !LATE_CONFIRMABLE.has(locked.status)) throw new Abort('NOT_APPLICABLE');
      if (!(await confirmAllocations(tx, b.id, passengers.length))) {
        throw new Error(`fresh holds for booking ${b.id} could not be confirmed`);
      }
      await applyCommand(
        tx,
        locked,
        locked.status === 'HELD' ? 'CONFIRM' : 'CONFIRM_LATE',
        input.actor,
        'late payment: seats re-allocated',
      );
      await inSameTx(tx);
      return 'CONFIRMED' as const;
    });
  } catch (err) {
    if (err instanceof Abort) return err.result;
    throw err;
  }
}

const LATE_CONFIRMABLE: ReadonlySet<BookingStatus> = new Set(['HELD', 'EXPIRED', 'ABANDONED']);
