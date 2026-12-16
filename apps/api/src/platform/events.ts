import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import type { Logger } from 'pino';
import type { Db, Tx } from './db.js';
import { consumeOnce, type PublishedEvent } from './outbox.js';
import { withTransaction } from './tx.js';

export const DOMAIN_EVENTS_QUEUE = 'domain-events';

/**
 * A reaction to a domain event. `handle` runs in a transaction together with the consumeOnce
 * marker, so a redelivered event never applies its DB effects twice. A handler that needs external
 * I/O (email, provider) must record the intent here and perform the I/O in a separate step.
 */
export interface EventHandler {
  /** Stable name; changing it makes the handler re-process old events. */
  consumer: string;
  eventTypes: readonly string[];
  handle(tx: Tx, event: PublishedEvent): Promise<void>;
}

export function createEventPublisher(connection: ConnectionOptions, prefix?: string) {
  const queue = new Queue<PublishedEvent>(DOMAIN_EVENTS_QUEUE, {
    connection,
    ...(prefix ? { prefix } : {}),
    defaultJobOptions: {
      attempts: 10,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: { age: 24 * 3600 },
      removeOnFail: { age: 7 * 24 * 3600 },
    },
  });
  return {
    queue,
    publish: async (events: PublishedEvent[]) => {
      // jobId = eventId: BullMQ ignores a duplicate while the earlier job is still retained.
      await queue.addBulk(
        events.map((e) => ({ name: e.eventType, data: e, opts: { jobId: e.eventId } })),
      );
    },
    close: () => queue.close(),
  };
}

export async function dispatchEvent(
  db: Db,
  handlers: readonly EventHandler[],
  event: PublishedEvent,
): Promise<number> {
  let applied = 0;
  for (const h of handlers) {
    if (!h.eventTypes.includes(event.eventType)) continue;
    // Each handler commits independently: a failure in one does not redo the others on retry.
    const ran = await withTransaction(db, async (tx) => {
      if (!(await consumeOnce(tx, h.consumer, event.eventId))) return false;
      await h.handle(tx, event);
      return true;
    });
    if (ran) applied++;
  }
  return applied;
}

export function createEventWorker(
  connection: ConnectionOptions,
  db: Db,
  handlers: readonly EventHandler[],
  log: Logger,
  prefix?: string,
) {
  const worker = new Worker<PublishedEvent>(
    DOMAIN_EVENTS_QUEUE,
    async (job) => {
      await dispatchEvent(db, handlers, job.data);
    },
    { connection, concurrency: 8, ...(prefix ? { prefix } : {}) },
  );
  worker.on('failed', (job, err) => {
    log.error(
      { err, eventId: job?.data.eventId, attempts: job?.attemptsMade },
      'event handling failed',
    );
  });
  return worker;
}
