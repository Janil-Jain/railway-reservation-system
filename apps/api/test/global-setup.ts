import { randomBytes } from 'node:crypto';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { createDb } from '../src/platform/db.js';
import { migrateToLatest } from '../src/platform/migrate.js';
import { adminUrl, baseTestUrl, withDatabase } from './helpers/urls.js';

declare module 'vitest' {
  export interface ProvidedContext {
    templateDatabase: string;
  }
}

/**
 * Runs once per test run: creates a migrated template database. Each test file then clones it
 * (CREATE DATABASE … TEMPLATE), which is much faster than migrating per file.
 */
export default async function setup(project: TestProject) {
  const name = `test_tpl_${randomBytes(4).toString('hex')}`;
  await adminQuery(`CREATE DATABASE ${name}`);
  const db = createDb(withDatabase(baseTestUrl(), name));
  try {
    await migrateToLatest(db);
  } finally {
    await db.destroy(); // a template must have no open connections while being cloned
  }
  project.provide('templateDatabase', name);

  return async () => {
    await adminQuery(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  };
}

async function adminQuery(text: string) {
  const client = new pg.Client({ connectionString: adminUrl() });
  await client.connect();
  try {
    await client.query(text);
  } finally {
    await client.end();
  }
}
