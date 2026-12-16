import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Db, Tx } from '../db.js';
import { IdempotencyKeyRequiredError } from '../errors.js';
import {
  executeIdempotent,
  hashRequest,
  type IdempotencyRequest,
  type StoredResponse,
} from '../idempotency.js';

const KeySchema = z.uuid();

/**
 * Runs a mutating route handler exactly once per Idempotency-Key and sends its response.
 * Replays carry `Idempotent-Replayed: true`. `owner` scopes keys, e.g. `user:<id>`.
 *
 *   app.post('/v1/bookings', async (req, reply) =>
 *     sendIdempotent(db, req, reply, `user:${req.user.id}`, (tx) => createBooking(tx, req.body)));
 */
/** Builds the idempotency identity of a request; throws if the Idempotency-Key header is invalid. */
export function idempotencyRequest(req: FastifyRequest, owner: string): IdempotencyRequest {
  const parsed = KeySchema.safeParse(req.headers['idempotency-key']);
  if (!parsed.success) throw new IdempotencyKeyRequiredError();
  const route = req.routeOptions.url ?? req.url;
  return {
    scope: `${owner}:${req.method} ${route}`,
    key: parsed.data,
    // Hash the concrete URL (path params) + body: same key with other params is a reuse.
    requestHash: hashRequest(req.method, req.url, req.body ?? null),
  };
}

export async function sendIdempotent(
  db: Db,
  req: FastifyRequest,
  reply: FastifyReply,
  owner: string,
  handler: (tx: Tx) => Promise<StoredResponse>,
  /** Headers derived from the response body, e.g. an ETag; applied to replays too. */
  headersFor?: (body: unknown) => Record<string, string>,
): Promise<FastifyReply> {
  const result = await executeIdempotent(db, idempotencyRequest(req, owner), handler);
  if (headersFor && result.statusCode < 300) void reply.headers(headersFor(result.body));
  return reply
    .code(result.statusCode)
    .header('idempotent-replayed', String(result.replayed))
    .send(result.body);
}
