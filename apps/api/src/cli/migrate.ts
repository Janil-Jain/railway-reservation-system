import { loadDatabaseUrl } from '../platform/config.js';
import { createDb } from '../platform/db.js';
import { migrateToLatest } from '../platform/migrate.js';

const db = createDb(loadDatabaseUrl());
try {
  const results = await migrateToLatest(db);
  if (results.length === 0) console.log('database is up to date');
  for (const r of results) console.log(`${r.status.padEnd(7)} ${r.migrationName}`);
} finally {
  await db.destroy();
}
