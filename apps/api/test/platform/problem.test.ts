import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { NotFoundError } from '../../src/platform/errors.js';
import { withTransaction } from '../../src/platform/tx.js';
import { createTestApp } from '../helpers/test-app.js';

describe('problem+json error responses', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;

  beforeAll(async () => {
    t = await createTestApp();
    t.app.get('/test/not-found', () => {
      throw new NotFoundError('Booking', { pnr: '1234567890' });
    });
    t.app.get('/test/boom', () => {
      throw new Error('secret internal detail');
    });
    t.app.post(
      '/test/validate',
      { schema: { body: z.object({ age: z.number().int().min(0) }) } },
      () => ({ ok: true }),
    );
    t.app.get('/test/lock-timeout', async () => {
      await sql`CREATE TABLE IF NOT EXISTS locked (id int PRIMARY KEY)`.execute(t.db);
      await sql`INSERT INTO locked VALUES (1) ON CONFLICT DO NOTHING`.execute(t.db);
      // Hold a row lock in one transaction while another times out waiting for it.
      return withTransaction(t.db, async (holder) => {
        await sql`SELECT * FROM locked WHERE id = 1 FOR UPDATE`.execute(holder);
        return withTransaction(t.db, async (waiter) => {
          await sql`SET LOCAL lock_timeout = '100ms'`.execute(waiter);
          await sql`SELECT * FROM locked WHERE id = 1 FOR UPDATE`.execute(waiter);
          return { unreachable: true };
        });
      });
    });
    await t.app.ready();
  });
  afterAll(() => t.close());

  it('renders AppErrors with a stable code, details and request id', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/test/not-found' });
    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.json()).toEqual({
      type: 'urn:railway:problem:not_found',
      title: 'Not Found',
      status: 404,
      code: 'NOT_FOUND',
      detail: 'Booking not found',
      pnr: '1234567890',
      requestId: res.headers['x-request-id'],
    });
  });

  it('reports schema validation failures as 400 VALIDATION_FAILED with issue paths', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/test/validate', payload: { age: -1 } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      code: 'VALIDATION_FAILED',
      issues: [expect.objectContaining({ path: 'body/age' })],
    });
  });

  it('hides internal error details behind a 500', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/test/boom' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(res.body).not.toContain('secret');
  });

  it('turns lock timeouts into a retryable 409 CONCURRENCY_CONFLICT', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/test/lock-timeout' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'CONCURRENCY_CONFLICT', retryable: true });
  });

  it('answers unknown routes and malformed JSON as problems', async () => {
    const missing = await t.app.inject({ method: 'GET', url: '/nope' });
    expect(missing.json()).toMatchObject({ status: 404, code: 'ROUTE_NOT_FOUND' });

    const malformed = await t.app.inject({
      method: 'POST',
      url: '/test/validate',
      headers: { 'content-type': 'application/json' },
      payload: '{"age":',
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.headers['content-type']).toContain('application/problem+json');
  });
});
