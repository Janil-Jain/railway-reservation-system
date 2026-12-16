import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  consumeOnce,
  emitEvent,
  relayOutboxBatch,
  requeueOutboxEvents,
  type PublishedEvent,
} from '../../src/platform/outbox.js';
import { withTransaction } from '../../src/platform/tx.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';

const event = (id: string) => ({
  eventType: 'TestHappened',
  aggregateType: 'test',
  aggregateId: id,
  payload: { id, tags: ['a', 'b'] },
});

describe('transactional outbox', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb({ maxConnections: 20 });
  });
  afterAll(() => t.drop());
  beforeEach(async () => {
    await sql`TRUNCATE outbox_events, consumed_events`.execute(t.db);
  });

  it('publishes an event only if its transaction commits', async () => {
    await withTransaction(t.db, (tx) => emitEvent(tx, event('committed')));
    await expect(
      withTransaction(t.db, async (tx) => {
        await emitEvent(tx, event('rolled-back'));
        throw new Error('business rule failed');
      }),
    ).rejects.toThrow('business rule failed');

    const published: PublishedEvent[] = [];
    await relayOutboxBatch(t.db, (events) => {
      published.push(...events);
      return Promise.resolve();
    });
    expect(published.map((e) => e.aggregateId)).toEqual(['committed']);
    expect(published[0]!.payload).toEqual({ id: 'committed', tags: ['a', 'b'] });
    expect(published[0]!.eventId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('marks published events so they are not relayed again', async () => {
    await withTransaction(t.db, (tx) => emitEvent(tx, event('once')));
    const publish = () => Promise.resolve();
    expect(await relayOutboxBatch(t.db, publish)).toBe(1);
    expect(await relayOutboxBatch(t.db, publish)).toBe(0);
  });

  it('leaves events unpublished when publishing fails (at-least-once)', async () => {
    await withTransaction(t.db, (tx) => emitEvent(tx, event('retry-me')));
    await expect(
      relayOutboxBatch(t.db, () => Promise.reject(new Error('redis down'))),
    ).rejects.toThrow('redis down');
    expect(await relayOutboxBatch(t.db, () => Promise.resolve())).toBe(1);
  });

  it('lets concurrent relays split the backlog without publishing anything twice', async () => {
    await withTransaction(t.db, async (tx) => {
      for (let i = 0; i < 50; i++) await emitEvent(tx, event(`e${i}`));
    });
    const seen: string[] = [];
    const slowPublish = async (events: PublishedEvent[]) => {
      await new Promise((r) => setTimeout(r, 20));
      seen.push(...events.map((e) => e.aggregateId));
    };
    await Promise.all(Array.from({ length: 5 }, () => relayOutboxBatch(t.db, slowPublish, 10)));
    while ((await relayOutboxBatch(t.db, slowPublish, 10)) > 0) {
      /* drain */
    }
    expect(seen).toHaveLength(50);
    expect(new Set(seen).size).toBe(50);
  });

  it('consumeOnce reports an already-handled event, even under concurrency', async () => {
    const eventId = '7c0d2b5e-1f0b-4a5e-9a51-0e0e2c7f6a10';
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        withTransaction(t.db, (tx) => consumeOnce(tx, 'test-consumer', eventId)),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await withTransaction(t.db, (tx) => consumeOnce(tx, 'other-consumer', eventId))).toBe(
      true,
    );
  });

  it('requeues events published in a window so a Redis loss can be replayed', async () => {
    const before = new Date(Date.now() - 60_000);
    await withTransaction(t.db, (tx) => emitEvent(tx, event('lost-in-redis')));
    expect(await relayOutboxBatch(t.db, () => Promise.resolve())).toBe(1);

    expect(await requeueOutboxEvents(t.db, before)).toBe(1);
    const replayed: string[] = [];
    await relayOutboxBatch(t.db, (events) => {
      replayed.push(...events.map((e) => e.aggregateId));
      return Promise.resolve();
    });
    expect(replayed).toEqual(['lost-in-redis']);
  });
});
