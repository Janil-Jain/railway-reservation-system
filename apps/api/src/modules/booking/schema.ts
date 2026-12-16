import type { BookingStatus, TravelClass } from '@railway/shared';
import type { ColumnType, Generated } from 'kysely';

export interface BookingsTable {
  id: Generated<string>;
  pnr: string;
  userId: string;
  trainRunId: number;
  travelClass: TravelClass;
  fromStopSeq: number;
  toStopSeq: number;
  trainNumber: string;
  fromStation: string;
  toStation: string;
  boardingAt: Date;
  status: BookingStatus;
  holdExpiresAt: ColumnType<Date | null, unknown, unknown>;
  totalMinor: number;
  currency: ColumnType<string, string | undefined, never>;
  version: ColumnType<number, never, unknown>;
  createdAt: ColumnType<Date, never, never>;
  updatedAt: ColumnType<Date, never, unknown>;
  confirmedAt: ColumnType<Date | null, unknown, unknown>;
}

export interface BookingPassengersTable {
  id: Generated<string>;
  bookingId: string;
  seq: number;
  fullName: string;
  age: number;
  gender: 'M' | 'F' | 'X';
  berthPreference: string | null;
  fareMinor: number;
  status: ColumnType<'ACTIVE' | 'CANCELLED', never, 'ACTIVE' | 'CANCELLED'>;
  cancelledAt: ColumnType<Date | null, never, unknown>;
  refundMinor: ColumnType<number | null, never, number>;
}

export interface BookingEventsTable {
  id: Generated<number>;
  bookingId: string;
  fromStatus: BookingStatus | null;
  toStatus: BookingStatus;
  reason: string | null;
  actor: string;
  createdAt: ColumnType<Date, never, never>;
}

declare module '../../platform/db.js' {
  interface Database {
    bookings: BookingsTable;
    bookingPassengers: BookingPassengersTable;
    bookingEvents: BookingEventsTable;
  }
}
