import type { BerthType, TravelClass } from '@railway/shared';
import type { ColumnType, Generated } from 'kysely';

export interface RunSeatsTable {
  id: Generated<number>;
  trainRunId: number;
  coachCode: string;
  seatNumber: number;
  travelClass: TravelClass;
  berthType: BerthType;
}

export type AllocationStatus = 'HELD' | 'CONFIRMED' | 'RELEASED';
export type ReleaseReason =
  'HOLD_EXPIRED' | 'ABANDONED' | 'CANCELLED' | 'RUN_CANCELLED' | 'REALLOCATED';

export interface SeatAllocationsTable {
  id: Generated<number>;
  trainRunId: number;
  runSeatId: number;
  travelClass: TravelClass;
  /** int4range [from, to); written with sql`int4range(…)`. */
  segment: ColumnType<string, unknown, never>;
  bookingId: string;
  passengerId: string;
  status: AllocationStatus;
  expiresAt: ColumnType<Date | null, unknown, unknown>;
  releasedReason: ReleaseReason | null;
  createdAt: ColumnType<Date, never, never>;
  updatedAt: ColumnType<Date, never, unknown>;
}

declare module '../../platform/db.js' {
  interface Database {
    runSeats: RunSeatsTable;
    seatAllocations: SeatAllocationsTable;
  }
}
