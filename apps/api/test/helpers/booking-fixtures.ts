import { randomUUID } from 'node:crypto';
import type { BookingResponse, CreateBookingRequest } from '@railway/shared';
import type { FastifyInstance } from 'fastify';
import type { TestUser } from './auth.js';

export const passenger = (n: number) => ({
  fullName: `Passenger ${n}`,
  age: 30 + n,
  gender: 'F' as const,
});

export function bookingRequest(
  trainRunId: number,
  over: Partial<CreateBookingRequest> = {},
): CreateBookingRequest {
  return {
    trainRunId,
    from: 'AAA',
    to: 'CCC',
    travelClass: '3A',
    passengers: [passenger(1)],
    ...over,
  };
}

export function postBooking(
  app: FastifyInstance,
  user: TestUser,
  body: object,
  key: string = randomUUID(),
) {
  return app.inject({
    method: 'POST',
    url: '/v1/bookings',
    payload: body,
    headers: { cookie: user.cookie, 'idempotency-key': key },
  });
}

/** Creates a HELD booking and returns it; throws on failure. */
export async function createHeldBooking(
  app: FastifyInstance,
  user: TestUser,
  body: CreateBookingRequest,
) {
  const res = await postBooking(app, user, body);
  if (res.statusCode !== 201) throw new Error(`booking failed: ${res.body}`);
  return res.json<BookingResponse>().booking;
}
