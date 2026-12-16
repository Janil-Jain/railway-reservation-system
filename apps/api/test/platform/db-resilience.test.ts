import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/platform/db.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';

describe('database pool resilience', () => {
  let t: TestDb;
  let db: Db;
  const errors: Error[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    db = createDb(t.url, { onIdleConnectionError: (e) => errors.push(e) });
  });
  afterAll(async () => {
    await db.destroy();
    await t.drop();
  });

  it('survives an idle connection being killed and keeps serving queries', async () => {
    const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(db);
    await sql`SELECT pg_terminate_backend(${rows[0]!.pid})`.execute(t.db);
    await expect.poll(() => errors.length).toBeGreaterThan(0);
    const after = await sql<{ ok: number }>`SELECT 1 AS ok`.execute(db);
    expect(after.rows[0]!.ok).toBe(1);
  });
});
