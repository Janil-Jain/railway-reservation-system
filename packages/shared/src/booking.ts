import { z } from 'zod';
import { BerthType, StationCode, TravelClass } from './catalog.js';

export const MAX_PASSENGERS_PER_BOOKING = 6;

export const BookingStatus = z.enum([
  'HELD',
  'CONFIRMED',
  'PARTIALLY_CANCELLED',
  'CANCELLED',
  'EXPIRED',
  'ABANDONED',
]);
export type BookingStatus = z.infer<typeof BookingStatus>;

export const Gender = z.enum(['M', 'F', 'X']);

export const PassengerInput = z.object({
  fullName: z.string().trim().min(1).max(100),
  age: z.number().int().min(0).max(125),
  gender: Gender,
  berthPreference: BerthType.optional(),
});
export type PassengerInput = z.infer<typeof PassengerInput>;

export const CreateBookingRequest = z.object({
  trainRunId: z.number().int().positive(),
  from: StationCode,
  to: StationCode,
  travelClass: TravelClass,
  passengers: z.array(PassengerInput).min(1).max(MAX_PASSENGERS_PER_BOOKING),
});
export type CreateBookingRequest = z.infer<typeof CreateBookingRequest>;

export const SeatView = z.object({
  coachCode: z.string(),
  seatNumber: z.number().int(),
  berthType: BerthType,
});

export const PassengerView = z.object({
  id: z.uuid(),
  fullName: z.string(),
  age: z.number().int(),
  gender: Gender,
  status: z.enum(['ACTIVE', 'CANCELLED']),
  fareMinor: z.number().int(),
  /** Set once cancelled: what this passenger's cancellation refunds. */
  refundMinor: z.number().int().nullable(),
  /** Null once the passenger no longer occupies a seat (expired, abandoned, cancelled). */
  seat: SeatView.nullable(),
});

export const RefundView = z.object({
  id: z.uuid(),
  amountMinor: z.number().int(),
  reason: z.enum([
    'PASSENGER_CANCELLED',
    'LATE_PAYMENT_NO_INVENTORY',
    'DUPLICATE_PAYMENT',
    'RUN_CANCELLED',
    'MANUAL',
  ]),
  status: z.enum(['PENDING', 'SUCCEEDED', 'FAILED']),
});
export type RefundView = z.infer<typeof RefundView>;

export const BookingView = z.object({
  id: z.uuid(),
  pnr: z.string().regex(/^[0-9]{10}$/),
  status: BookingStatus,
  trainRunId: z.number(),
  trainNumber: z.string(),
  from: z.string(),
  to: z.string(),
  boardingAt: z.iso.datetime(),
  travelClass: TravelClass,
  /** Set while HELD: pay before this instant or the seats are released. */
  holdExpiresAt: z.iso.datetime().nullable(),
  totalMinor: z.number().int(),
  currency: z.literal('INR'),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  passengers: z.array(PassengerView),
  refunds: z.array(RefundView),
});
export type BookingView = z.infer<typeof BookingView>;

export const BookingResponse = z.object({ booking: BookingView });
export type BookingResponse = z.infer<typeof BookingResponse>;

export const BookingListResponse = z.object({ bookings: z.array(BookingView) });
export type BookingListResponse = z.infer<typeof BookingListResponse>;

export const Pnr = z.string().regex(/^[0-9]{10}$/, 'PNR is 10 digits');

export const CancelPassengersRequest = z.object({
  passengerIds: z.array(z.uuid()).min(1).max(MAX_PASSENGERS_PER_BOOKING),
});
export type CancelPassengersRequest = z.infer<typeof CancelPassengersRequest>;

export const CancellationResponse = z.object({
  booking: BookingView,
  cancellation: z.object({
    passengerIds: z.array(z.uuid()),
    refundMinor: z.number().int(),
    deductionMinor: z.number().int(),
  }),
});
export type CancellationResponse = z.infer<typeof CancellationResponse>;
