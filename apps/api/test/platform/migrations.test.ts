import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateToLatest } from '../../src/platform/migrate.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';

describe('migrations', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(() => t.drop());

  it('are already applied to cloned test databases, and re-running is a no-op', async () => {
    expect(await migrateToLatest(t.db)).toEqual([]);
  });

  it('create the platform tables and extensions', async () => {
    const { rows } = await sql<{ name: string }>`
      SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'
      UNION ALL SELECT extname FROM pg_extension`.execute(t.db);
    expect(rows.map((r) => r.name)).toEqual(
      expect.arrayContaining([
        'idempotency_keys',
        'outbox_events',
        'consumed_events',
        'btree_gist',
        'pgcrypto',
      ]),
    );
  });
});
