import { sql } from 'kysely';
import { jsonb, type Db, type Tx } from './db.js';
import { withTransaction } from './tx.js';

export interface DomainEvent<P = unknown> {
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: P;
}

export interface PublishedEvent<P = unknown> extends DomainEvent<P> {
  /** Stable id; consumers dedupe on it via consumeOnce(). */
  eventId: string;
  occurredAt: string;
}

/**
 * Records an event in the caller's transaction (invariant I10): it is published if and only if the
 * state change that caused it commits.
 */
export async function emitEvent(tx: Tx, event: DomainEvent): Promise<void> {
  await tx
    .insertInto('outboxEvents')
    .values({
      eventType: event.eventType,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      payload: jsonb(event.payload),
      publishedAt: null,
    })
    .execute();
}

/**
 * Publishes one batch of unpublished events, oldest first, and marks them published.
 * Safe to run from several workers at once (SKIP LOCKED). Delivery is at-least-once: if marking
 * fails after `publish` succeeded, the batch is published again, so consumers must use consumeOnce.
 * Ordering is not guaranteed across concurrent relays; consumers must check current state rather
 * than rely on event order.
 *
 * `publish` talks to Redis, our own infrastructure, while outbox rows are locked. This is the one
 * sanctioned exception to "no external I/O in a transaction": it locks only outbox rows, never
 * business rows.
 */
export async function relayOutboxBatch(
  db: Db,
  publish: (events: PublishedEvent[]) => Promise<void>,
  limit = 100,
): Promise<number> {
  return withTransaction(db, async (tx) => {
    const rows = await tx
      .selectFrom('outboxEvents')
      .select([
        'id',
        'eventId',
        'eventType',
        'aggregateType',
        'aggregateId',
        'payload',
        'createdAt',
      ])
      .where('publishedAt', 'is', null)
      .orderBy('id')
      .limit(limit)
      .forUpdate()
      .skipLocked()
      .execute();
    if (rows.length === 0) return 0;

    await publish(
      rows.map((r) => ({
        eventId: r.eventId,
        eventType: r.eventType,
        aggregateType: r.aggregateType,
        aggregateId: r.aggregateId,
        payload: r.payload,
        occurredAt: r.createdAt.toISOString(),
      })),
    );
    await tx
      .updateTable('outboxEvents')
      .set({ publishedAt: sql<Date>`now()` })
      .where(
        'id',
        'in',
        rows.map((r) => r.id),
      )
      .execute();
    return rows.length;
  });
}

/**
 * Records that `consumer` handled `eventId`, inside the consumer's own transaction.
 * Returns false if it was already handled, in which case the caller must skip the side effects.
 */
export async function consumeOnce(tx: Tx, consumer: string, eventId: string): Promise<boolean> {
  const row = await tx
    .insertInto('consumedEvents')
    .values({ consumer, eventId })
    .onConflict((oc) => oc.doNothing())
    .returning('eventId')
    .executeTakeFirst();
  return row !== undefined;
}

export async function purgePublishedEvents(db: Db, olderThanDays = 7): Promise<number> {
  const res = await db
    .deleteFrom('outboxEvents')
    .where('publishedAt', '<', sql<Date>`now() - make_interval(days => ${olderThanDays})`)
    .executeTakeFirst();
  return Number(res.numDeletedRows);
}

/**
 * Disaster recovery: marks events published since `since` as unpublished, so the relay sends them
 * again. Use after Redis lost queued jobs (failover without AOF, FLUSHALL, …). Consumers dedupe via
 * consumeOnce, so replaying already-handled events is harmless.
 */
export async function requeueOutboxEvents(db: Db, since: Date): Promise<number> {
  const res = await db
    .updateTable('outboxEvents')
    .set({ publishedAt: null })
    .where('publishedAt', '>=', since)
    .executeTakeFirst();
  return Number(res.numUpdatedRows);
}
