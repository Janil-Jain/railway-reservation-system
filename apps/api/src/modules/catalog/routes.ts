import {
  CreateStationRequest,
  CreateTrainRequest,
  ScheduleRunsRequest,
  SearchQuery,
  SearchResponse,
  Station,
  TrainNumber,
} from '@railway/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../../platform/db.js';
import { sendIdempotent } from '../../platform/http/idempotent-route.js';
import { currentUser, requireAdmin } from '../identity/index.js';
import * as service from './service.js';
import { listStations } from './repository.js';

export interface CatalogDeps {
  db: Db;
  provisionSeats: service.RunSeatProvisioner;
  availability: service.AvailabilityProvider;
}

export function catalogRoutes(deps: CatalogDeps) {
  return (app: FastifyInstance) => {
    const r = app.withTypeProvider<ZodTypeProvider>();
    const { db } = deps;

    // ── public ──
    r.get(
      '/search',
      { schema: { querystring: SearchQuery, response: { 200: SearchResponse } } },
      async (req) => ({
        results: await service.search(db, req.query, deps.availability),
      }),
    );

    r.get(
      '/stations',
      {
        schema: {
          querystring: z.object({ q: z.string().trim().max(50).optional() }),
          response: { 200: z.object({ stations: z.array(Station) }) },
        },
      },
      async (req) => ({ stations: await listStations(db, req.query.q) }),
    );

    // ── admin (idempotent) ──
    const owner = (req: Parameters<typeof currentUser>[0]) => `user:${currentUser(req).id}`;

    r.post(
      '/admin/stations',
      { schema: { body: CreateStationRequest }, preHandler: requireAdmin },
      (req, reply) =>
        sendIdempotent(db, req, reply, owner(req), async (tx) => ({
          statusCode: 201,
          body: { station: await service.createStation(tx, req.body) },
        })),
    );

    r.post(
      '/admin/trains',
      { schema: { body: CreateTrainRequest }, preHandler: requireAdmin },
      (req, reply) =>
        sendIdempotent(db, req, reply, owner(req), async (tx) => ({
          statusCode: 201,
          body: { train: await service.createTrain(tx, req.body) },
        })),
    );

    r.post(
      '/admin/train-runs/:id/cancellation',
      { schema: { params: z.object({ id: z.coerce.number().int().positive() }) }, preHandler: requireAdmin },
      (req, reply) =>
        sendIdempotent(db, req, reply, owner(req), async (tx) => ({
          statusCode: 200,
          body: await service.cancelRun(tx, req.params.id, owner(req)),
        })),
    );

    r.post(
      '/admin/trains/:number/runs',
      {
        schema: { params: z.object({ number: TrainNumber }), body: ScheduleRunsRequest },
        preHandler: requireAdmin,
      },
      (req, reply) =>
        sendIdempotent(db, req, reply, owner(req), async (tx) => ({
          statusCode: 201,
          body: {
            created: await service.scheduleRuns(
              tx,
              req.params.number,
              req.body,
              deps.provisionSeats,
            ),
          },
        })),
    );
  };
}
