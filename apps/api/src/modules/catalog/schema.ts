import type { CoachInput, TravelClass } from '@railway/shared';
import type { ColumnType, Generated } from 'kysely';

export interface StationsTable {
  id: Generated<number>;
  code: string;
  name: string;
  timezone: string;
}

export interface TrainsTable {
  id: Generated<number>;
  number: string;
  name: string;
  departureTime: string;
  runsOn: number[];
}

export interface TrainStopsTable {
  trainId: number;
  stopSeq: number;
  stationId: number;
  arrivalOffsetMin: number | null;
  departureOffsetMin: number | null;
  distanceKm: number;
}

export interface CoachLayoutsTable {
  id: Generated<number>;
  trainId: number;
  coachCode: string;
  travelClass: TravelClass;
  berths: ColumnType<CoachInput['berths'], unknown, unknown>;
}

export interface FareRulesTable {
  trainId: number;
  travelClass: TravelClass;
  baseMinor: number;
  perKmMinor: number;
  currency: ColumnType<string, string | undefined, string>;
}

export interface TrainRunsTable {
  id: Generated<number>;
  trainId: number;
  serviceDate: ColumnType<string, string, string>;
  departsAt: Date;
  bookingOpensAt: Date;
  status: ColumnType<'SCHEDULED' | 'CANCELLED', 'SCHEDULED' | undefined, 'SCHEDULED' | 'CANCELLED'>;
  createdAt: ColumnType<Date, never, never>;
}

declare module '../../platform/db.js' {
  interface Database {
    stations: StationsTable;
    trains: TrainsTable;
    trainStops: TrainStopsTable;
    coachLayouts: CoachLayoutsTable;
    fareRules: FareRulesTable;
    trainRuns: TrainRunsTable;
  }
}
