import {
  BookingListResponse,
  BookingResponse,
  CancelPassengersRequest,
  CreateBookingRequest,
  Pnr,
  type BookingView,
} from '@railway/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../../platform/db.js';
import { sendIdempotent } from '../../platform/http/idempotent-route.js';
import { currentUser, requireUser } from '../identity/index.js';
import * as service from './service.js';

export interface BookingRouteDeps extends service.BookingDeps {
  db: Db;
}

/** ETag = booking version: lets clients detect that a booking changed since they last saw it. */
const etagOf = (body: unknown) => ({
  etag: `"${String((body as { booking: BookingView }).booking.version)}"`,
});

export function bookingRoutes(deps: BookingRouteDeps) {
  return (app: FastifyInstance) => {
    const r = app.withTypeProvider<ZodTypeProvider>();
    const { db } = deps;

    r.post(
      '/bookings',
      { schema: { body: CreateBookingRequest }, preHandler: requireUser },
      (req, reply) => {
        const user = currentUser(req);
        return sendIdempotent(
          db,
          req,
          reply,
          `user:${user.id}`,
          async (tx) => ({
            statusCode: 201,
            body: { booking: await service.createBooking(tx, deps, user, req.body) },
          }),
          etagOf,
        );
      },
    );

    r.post(
      '/bookings/:id/abandon',
      { schema: { params: z.object({ id: z.uuid() }) }, preHandler: requireUser },
      (req, reply) => {
        const user = currentUser(req);
        return sendIdempotent(
          db,
          req,
          reply,
          `user:${user.id}`,
          async (tx) => ({
            statusCode: 200,
            body: { booking: await service.abandonBooking(tx, deps, user, req.params.id) },
          }),
          etagOf,
        );
      },
    );

    r.post(
      '/bookings/:id/cancellations',
      {
        schema: { params: z.object({ id: z.uuid() }), body: CancelPassengersRequest },
        preHandler: requireUser,
      },
      (req, reply) => {
        const user = currentUser(req);
        return sendIdempotent(
          db,
          req,
          reply,
          `user:${user.id}`,
          async (tx) => ({
            statusCode: 200,
            body: await service.cancelPassengers(
              tx,
              deps,
              user,
              req.params.id,
              req.body.passengerIds,
            ),
          }),
          etagOf,
        );
      },
    );

    r.get(
      '/bookings/:pnr',
      {
        schema: { params: z.object({ pnr: Pnr }), response: { 200: BookingResponse } },
        preHandler: requireUser,
      },
      async (req, reply) => {
        const booking = await service.getBookingByPnr(db, deps, currentUser(req), req.params.pnr);
        return reply.headers(etagOf({ booking })).send({ booking });
      },
    );

    r.get(
      '/me/bookings',
      { schema: { response: { 200: BookingListResponse } }, preHandler: requireUser },
      async (req) => ({ bookings: await service.listBookings(db, deps, currentUser(req)) }),
    );
  };
}
