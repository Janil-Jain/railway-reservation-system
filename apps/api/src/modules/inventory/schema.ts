import type { BerthType, TravelClass } from '@railway/shared';
import type { Generated } from 'kysely';

export interface RunSeatsTable {
  id: Generated<number>;
  trainRunId: number;
  coachCode: string;
  seatNumber: number;
  travelClass: TravelClass;
  berthType: BerthType;
}

declare module '../../platform/db.js' {
  interface Database {
    runSeats: RunSeatsTable;
  }
}
