import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { canonicalJson } from './canonical-json.js';
import { jsonb, type Db, type Tx } from './db.js';
import {
  ConcurrencyConflictError,
  IdempotencyKeyReusedError,
  RequestInProgressError,
} from './errors.js';
import { withTransaction } from './tx.js';

/** How long one attempt owns a key before another attempt may take over (crash recovery). */
const CLAIM_SECONDS = 30;

export interface IdempotencyRequest {
  /** Who and what, e.g. `user:<uuid>:POST /v1/bookings`. Keys are unique per scope. */
  scope: string;
  key: string;
  requestHash: Buffer;
}

export interface StoredResponse {
  statusCode: number;
  body: unknown;
}

export interface IdempotentResult extends StoredResponse {
  replayed: boolean;
}

export function hashRequest(method: string, route: string, body: unknown): Buffer {
  return createHash('sha256')
    .update(`${method} ${route}\n${canonicalJson(body)}`)
    .digest();
}

/**
 * Executes `handler` at most once per (scope, key) — see booking-invariants.md §7.
 *
 * 1. Claim the key (or replay the stored response, or reject a reuse / in-flight duplicate).
 * 2. Run the handler in a transaction that ALSO marks the key COMPLETED with the response, so the
 *    effect and the record of it commit atomically (invariant I6).
 * 3. If the handler fails, release the claim so the client may retry with the same key.
 */
export async function executeIdempotent(
  db: Db,
  req: IdempotencyRequest,
  handler: (tx: Tx) => Promise<StoredResponse>,
): Promise<IdempotentResult> {
  const claim = await claimKey(db, req);
  if (claim.kind === 'replay') return { ...claim.response, replayed: true };

  try {
    const response = await withTransaction(db, async (tx) => {
      const result = await handler(tx);
      const completed = await tx
        .updateTable('idempotencyKeys')
        .set({
          status: 'COMPLETED',
          responseCode: result.statusCode,
          responseBody: jsonb(result.body),
        })
        .where('scope', '=', req.scope)
        .where('key', '=', req.key)
        .where('claimToken', '=', claim.token)
        .where('status', '=', 'IN_PROGRESS')
        .executeTakeFirst();
      // Our claim was taken over after it went stale and the other attempt won. Roll back.
      if (completed.numUpdatedRows !== 1n) throw new ConcurrencyConflictError();
      return result;
    });
    return { ...response, replayed: false };
  } catch (err) {
    await db
      .deleteFrom('idempotencyKeys')
      .where('scope', '=', req.scope)
      .where('key', '=', req.key)
      .where('claimToken', '=', claim.token)
      .where('status', '=', 'IN_PROGRESS')
      .execute();
    throw err;
  }
}

type Claim = { kind: 'claimed'; token: string } | { kind: 'replay'; response: StoredResponse };

async function claimKey(db: Db, req: IdempotencyRequest): Promise<Claim> {
  const token = randomUUID();
  const inserted = await db
    .insertInto('idempotencyKeys')
    .values({
      scope: req.scope,
      key: req.key,
      requestHash: req.requestHash,
      claimToken: token,
      status: 'IN_PROGRESS',
      responseCode: null,
      responseBody: null,
      lockedUntil: sql<Date>`now() + make_interval(secs => ${CLAIM_SECONDS})`,
    })
    .onConflict((oc) => oc.doNothing())
    .returning('key')
    .executeTakeFirst();
  if (inserted) return { kind: 'claimed', token };

  return withTransaction(db, async (tx) => {
    const row = await tx
      .selectFrom('idempotencyKeys')
      .select(['requestHash', 'status', 'responseCode', 'responseBody'])
      .select(sql<boolean>`locked_until > now()`.as('locked'))
      .where('scope', '=', req.scope)
      .where('key', '=', req.key)
      .forUpdate()
      .executeTakeFirst();
    // Released between our insert and select by a failed attempt: let the client retry.
    if (!row) throw new RequestInProgressError();
    if (!row.requestHash.equals(req.requestHash)) throw new IdempotencyKeyReusedError();
    if (row.status === 'COMPLETED') {
      return {
        kind: 'replay',
        response: { statusCode: row.responseCode ?? 200, body: row.responseBody },
      };
    }
    if (row.locked) throw new RequestInProgressError();
    // The previous attempt crashed or stalled without committing. Take over the key.
    await tx
      .updateTable('idempotencyKeys')
      .set({
        claimToken: token,
        lockedUntil: sql<Date>`now() + make_interval(secs => ${CLAIM_SECONDS})`,
      })
      .where('scope', '=', req.scope)
      .where('key', '=', req.key)
      .execute();
    return { kind: 'claimed', token };
  });
}

export async function purgeIdempotencyKeys(db: Db, olderThanHours = 24): Promise<number> {
  const res = await db
    .deleteFrom('idempotencyKeys')
    .where('createdAt', '<', sql<Date>`now() - make_interval(hours => ${olderThanHours})`)
    .executeTakeFirst();
  return Number(res.numDeletedRows);
}
