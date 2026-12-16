import { randomBytes } from 'node:crypto';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EventHandler } from '../../src/platform/events.js';
import { dispatchEvent } from '../../src/platform/events.js';
import { emitEvent, type PublishedEvent } from '../../src/platform/outbox.js';
import { withTransaction } from '../../src/platform/tx.js';
import { startWorker } from '../../src/worker/runtime.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';
import { testRedisUrl } from '../helpers/urls.js';

describe('worker: outbox → BullMQ → handlers', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(() => t.drop());

  it('delivers a committed event to its handler exactly once in effect', async () => {
    const received: PublishedEvent[] = [];
    const handler: EventHandler = {
      consumer: 'test-recorder',
      eventTypes: ['TestHappened'],
      handle: (_tx, e) => {
        received.push(e);
        return Promise.resolve();
      },
    };
    const worker = startWorker({
      db: t.db,
      redis: { url: testRedisUrl(), maxRetriesPerRequest: null },
      log: pino({ level: 'silent' }),
      handlers: [handler],
      queuePrefix: `test-${randomBytes(4).toString('hex')}`,
      outboxPollMs: 50,
    });
    try {
      await withTransaction(t.db, (tx) =>
        emitEvent(tx, {
          eventType: 'TestHappened',
          aggregateType: 'test',
          aggregateId: 'agg-1',
          payload: { n: 1 },
        }),
      );
      await expect.poll(() => received.length, { timeout: 10_000 }).toBe(1);
      expect(received[0]).toMatchObject({ aggregateId: 'agg-1', payload: { n: 1 } });

      // A redelivery of the same event (at-least-once) must not re-run the handler.
      expect(await dispatchEvent(t.db, [handler], received[0]!)).toBe(0);
      expect(received).toHaveLength(1);
    } finally {
      await worker.stop();
    }
  });

  it('rolls back a failing handler so a retry can apply it', async () => {
    let attempts = 0;
    const flaky: EventHandler = {
      consumer: 'flaky',
      eventTypes: ['TestHappened'],
      handle: () => {
        attempts++;
        return attempts === 1 ? Promise.reject(new Error('transient')) : Promise.resolve();
      },
    };
    const e: PublishedEvent = {
      eventId: '0f8f3c1e-5d7a-4c55-9a0c-3a8f1f6b2d11',
      eventType: 'TestHappened',
      aggregateType: 'test',
      aggregateId: 'agg-2',
      payload: {},
      occurredAt: new Date().toISOString(),
    };
    await expect(dispatchEvent(t.db, [flaky], e)).rejects.toThrow('transient');
    expect(await dispatchEvent(t.db, [flaky], e)).toBe(1);
    expect(await dispatchEvent(t.db, [flaky], e)).toBe(0);
    expect(attempts).toBe(2);
  });
});
