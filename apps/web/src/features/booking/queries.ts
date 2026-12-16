import {
  BookingListResponse,
  BookingResponse,
  CancellationResponse,
  PaymentResponse,
  type CreateBookingRequest,
} from '@railway/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api.js';

export const bookingKey = (pnr: string) => ['booking', pnr] as const;

/**
 * A booking. `pollWhileHeldMs` re-fetches while it is still HELD: after paying (waiting for the
 * worker to confirm) or after the hold lapsed (waiting for the sweeper to release the seats).
 */
export function useBooking(pnr: string, opts: { pollWhileHeldMs?: number | false } = {}) {
  return useQuery({
    queryKey: bookingKey(pnr),
    queryFn: () => api(`/v1/bookings/${pnr}`, { schema: BookingResponse }),
    select: (d) => d.booking,
    refetchInterval: (q) =>
      opts.pollWhileHeldMs && q.state.data?.booking.status === 'HELD'
        ? opts.pollWhileHeldMs
        : false,
  });
}

export function useMyBookings() {
  return useQuery({
    queryKey: ['my-bookings'],
    queryFn: () => api('/v1/me/bookings', { schema: BookingListResponse }),
    select: (d) => d.bookings,
  });
}

export function useCreateBooking() {
  return useMutation({
    mutationFn: ({ body, key }: { body: CreateBookingRequest; key: string }) =>
      api('/v1/bookings', { method: 'POST', body, idempotencyKey: key, schema: BookingResponse }),
  });
}

export function useStartPayment() {
  return useMutation({
    mutationFn: ({ bookingId, key }: { bookingId: string; key: string }) =>
      api(`/v1/bookings/${bookingId}/payments`, {
        method: 'POST',
        idempotencyKey: key,
        schema: PaymentResponse,
      }),
  });
}

export function useReleaseHold(pnr: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ bookingId, key }: { bookingId: string; key: string }) =>
      api(`/v1/bookings/${bookingId}/abandon`, {
        method: 'POST',
        idempotencyKey: key,
        schema: BookingResponse,
      }),
    onSuccess: (res) => qc.setQueryData(bookingKey(pnr), res),
  });
}

export function useCancelPassengers(pnr: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      bookingId,
      passengerIds,
      key,
    }: {
      bookingId: string;
      passengerIds: string[];
      key: string;
    }) =>
      api(`/v1/bookings/${bookingId}/cancellations`, {
        method: 'POST',
        body: { passengerIds },
        idempotencyKey: key,
        schema: CancellationResponse,
      }),
    onSuccess: (res) => qc.setQueryData(bookingKey(pnr), { booking: res.booking }),
  });
}
