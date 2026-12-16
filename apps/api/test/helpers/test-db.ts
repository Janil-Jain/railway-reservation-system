import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { inject } from 'vitest';
import { createDb, type Db } from '../../src/platform/db.js';
import { adminUrl, baseTestUrl, withDatabase } from './urls.js';

export interface TestDb {
  db: Db;
  url: string;
  drop: () => Promise<void>;
}

/**
 * Creates an isolated, fully migrated database for one test file (cloned from the run's template).
 * Real Postgres on purpose: locking, constraints and isolation cannot be faked.
 */
export async function createTestDb(options: { maxConnections?: number } = {}): Promise<TestDb> {
  const name = `test_${randomBytes(6).toString('hex')}`;
  await admin(`CREATE DATABASE ${name} TEMPLATE ${inject('templateDatabase')}`);
  const url = withDatabase(baseTestUrl(), name);
  // Dropping the database terminates pooled connections; that is expected here.
  const db = createDb(url, { ...options, onIdleConnectionError: () => {} });
  return {
    db,
    url,
    drop: async () => {
      await db.destroy();
      await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    },
  };
}

async function admin(text: string) {
  const client = new pg.Client({ connectionString: adminUrl() });
  await client.connect();
  try {
    await client.query(text);
  } finally {
    await client.end();
  }
}
