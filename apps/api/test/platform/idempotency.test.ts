import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Tx } from '../../src/platform/db.js';
import { ConflictError } from '../../src/platform/errors.js';
import { sendIdempotent } from '../../src/platform/http/idempotent-route.js';
import { createTestApp } from '../helpers/test-app.js';

/**
 * Exercises invariant I6 through a real HTTP route whose effect is a row in `effects`.
 */
describe('idempotent mutations', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let gate: Promise<void> | undefined;

  const effectCount = async () =>
    Number((await sql<{ n: string }>`SELECT count(*) AS n FROM effects`.execute(t.db)).rows[0]!.n);

  beforeAll(async () => {
    t = await createTestApp();
    await sql`CREATE TABLE effects (id serial PRIMARY KEY, label text NOT NULL)`.execute(t.db);
    t.app.post(
      '/test/effects',
      { schema: { body: z.object({ label: z.string(), fail: z.boolean().optional() }) } },
      (req, reply) =>
        sendIdempotent(t.db, req, reply, 'user:test', async (tx: Tx) => {
          await gate;
          if (req.body.fail) throw new ConflictError('NOPE', 'domain says no');
          const row = await sql<{ id: number }>`
            INSERT INTO effects (label) VALUES (${req.body.label}) RETURNING id`.execute(tx);
          return { statusCode: 201, body: { id: row.rows[0]!.id, label: req.body.label } };
        }),
    );
    await t.app.ready();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    gate = undefined;
    await sql`TRUNCATE effects, idempotency_keys`.execute(t.db);
  });

  const post = (key: string | undefined, body: object) =>
    t.app.inject({
      method: 'POST',
      url: '/test/effects',
      headers: key ? { 'idempotency-key': key } : {},
      payload: body,
    });

  it('executes once and replays the identical response for a retry', async () => {
    const key = randomUUID();
    const first = await post(key, { label: 'a' });
    const second = await post(key, { label: 'a' });

    expect(first.statusCode).toBe(201);
    expect(first.headers['idempotent-replayed']).toBe('false');
    expect(second.statusCode).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json()).toEqual(first.json());
    expect(await effectCount()).toBe(1);
  });

  it('treats a different body with the same key as misuse (422)', async () => {
    const key = randomUUID();
    await post(key, { label: 'a' });
    const reuse = await post(key, { label: 'b' });
    expect(reuse.statusCode).toBe(422);
    expect(reuse.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    expect(await effectCount()).toBe(1);
  });

  it('hashes bodies canonically: key order does not matter', async () => {
    const key = randomUUID();
    await post(key, { label: 'a', fail: false });
    const res = await t.app.inject({
      method: 'POST',
      url: '/test/effects',
      headers: { 'idempotency-key': key, 'content-type': 'application/json' },
      payload: '{"fail":false,"label":"a"}',
    });
    expect(res.headers['idempotent-replayed']).toBe('true');
  });

  it.each([
    ['missing', undefined],
    ['not a uuid', 'abc'],
  ])('requires a UUID key (%s)', async (_name, key) => {
    const res = await post(key, { label: 'a' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
    expect(await effectCount()).toBe(0);
  });

  it('scopes keys per owner and route: the same key in another scope is independent', async () => {
    const key = randomUUID();
    await post(key, { label: 'a' });
    await sql`UPDATE idempotency_keys SET scope = 'user:someone-else:POST /test/effects'`.execute(
      t.db,
    );
    const res = await post(key, { label: 'a' });
    expect(res.headers['idempotent-replayed']).toBe('false');
    expect(await effectCount()).toBe(2);
  });

  it('releases the key when the handler fails, so the client can retry', async () => {
    const key = randomUUID();
    const failed = await post(key, { label: 'a', fail: true });
    expect(failed.statusCode).toBe(409);
    expect(failed.json()).toMatchObject({ code: 'NOPE' });

    // Same body (fail: true) would fail again; a corrected retry must use a new key, but the
    // original key must not be stuck IN_PROGRESS either:
    const rows = await sql`SELECT 1 FROM idempotency_keys`.execute(t.db);
    expect(rows.rows).toHaveLength(0);
  });

  it('runs the effect once under concurrent duplicates; others replay or get 409', async () => {
    const key = randomUUID();
    let open!: () => void;
    gate = new Promise((r) => (open = r));

    const inflight = Array.from({ length: 10 }, () => post(key, { label: 'race' }));
    await new Promise((r) => setTimeout(r, 100));
    open();
    const results = await Promise.all(inflight);

    const created = results.filter((r) => r.headers['idempotent-replayed'] === 'false');
    expect(created).toHaveLength(1);
    for (const r of results) {
      if (r.statusCode === 201) expect(r.json()).toEqual(created[0]!.json());
      else expect(r.json()).toMatchObject({ code: 'REQUEST_IN_PROGRESS', retryable: true });
    }
    expect(await effectCount()).toBe(1);
  });

  it('lets a retry take over a key whose previous attempt crashed (stale claim)', async () => {
    const key = randomUUID();
    await post(key, { label: 'x' });
    // Rewind to "claimed, then crashed before commit": nothing committed, claim expired.
    await sql`UPDATE idempotency_keys
              SET status = 'IN_PROGRESS', response_code = NULL, response_body = NULL,
                  claim_token = gen_random_uuid(), locked_until = now() - interval '1 second'`.execute(
      t.db,
    );
    await sql`TRUNCATE effects`.execute(t.db);

    const retry = await post(key, { label: 'x' });
    expect(retry.statusCode).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBe('false');
    expect(await effectCount()).toBe(1);
  });

  it('commits only one effect when a stalled attempt resumes after its claim was taken over', async () => {
    const key = randomUUID();
    let open!: () => void;
    gate = new Promise((r) => (open = r));

    const stalled = post(key, { label: 'slow' });
    await new Promise((r) => setTimeout(r, 50));
    await sql`UPDATE idempotency_keys SET locked_until = now() - interval '1 second'`.execute(t.db);
    const takeover = post(key, { label: 'slow' });
    await new Promise((r) => setTimeout(r, 50));
    open();

    const results = await Promise.all([stalled, takeover]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.statusCode === 409)!.json()).toMatchObject({
      code: 'CONCURRENCY_CONFLICT',
    });
    expect(await effectCount()).toBe(1);
    const replay = await post(key, { label: 'slow' });
    expect(replay.headers['idempotent-replayed']).toBe('true');
  });

  it('rejects a duplicate while the original attempt still holds a fresh claim', async () => {
    const key = randomUUID();
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    const original = post(key, { label: 'slow' });
    await new Promise((r) => setTimeout(r, 50));
    const duplicate = await post(key, { label: 'slow' });
    open();
    expect(duplicate.statusCode).toBe(409);
    expect((await original).statusCode).toBe(201);
  });
});
