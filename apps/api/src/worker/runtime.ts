import type { ConnectionOptions } from 'bullmq';
import type { Logger } from 'pino';
import type { Db } from '../platform/db.js';
import { createEventPublisher, createEventWorker, type EventHandler } from '../platform/events.js';
import { purgeIdempotencyKeys } from '../platform/idempotency.js';
import { purgePublishedEvents, relayOutboxBatch } from '../platform/outbox.js';
import { startPeriodicTasks, type PeriodicTask } from '../platform/periodic.js';

export interface WorkerDeps {
  db: Db;
  redis: ConnectionOptions;
  log: Logger;
  /** Module event handlers, wired by the composition root. */
  handlers?: readonly EventHandler[];
  /** Module maintenance tasks (hold sweeper, payment reconciler, refund executor, …). */
  tasks?: readonly PeriodicTask[];
  /** BullMQ key prefix; tests use a unique one. */
  queuePrefix?: string;
  outboxPollMs?: number;
}

export function startWorker(deps: WorkerDeps) {
  const publisher = createEventPublisher(deps.redis, deps.queuePrefix);
  const eventWorker = createEventWorker(
    deps.redis,
    deps.db,
    deps.handlers ?? [],
    deps.log,
    deps.queuePrefix,
  );

  const platformTasks: PeriodicTask[] = [
    {
      name: 'outbox-relay',
      everyMs: deps.outboxPollMs ?? 500,
      // Drain the backlog: keep relaying full batches before sleeping.
      run: async () => {
        let total = 0;
        for (;;) {
          const n = await relayOutboxBatch(deps.db, publisher.publish);
          total += n;
          if (n < 100) return total;
        }
      },
    },
    { name: 'idempotency-purge', everyMs: 3_600_000, run: () => purgeIdempotencyKeys(deps.db) },
    { name: 'outbox-purge', everyMs: 3_600_000, run: () => purgePublishedEvents(deps.db) },
  ];
  const periodic = startPeriodicTasks([...platformTasks, ...(deps.tasks ?? [])], deps.log);

  return {
    async stop() {
      await periodic.stop();
      await eventWorker.close();
      await publisher.close();
    },
  };
}
