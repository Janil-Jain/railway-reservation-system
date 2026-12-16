// Usage: pnpm --filter @railway/api events:requeue -- 2026-12-16T10:00:00Z
import { loadDatabaseUrl } from '../platform/config.js';
import { createDb } from '../platform/db.js';
import { requeueOutboxEvents } from '../platform/outbox.js';

const since = new Date(process.argv[2] ?? '');
if (Number.isNaN(since.getTime())) {
  console.error('usage: events:requeue <ISO timestamp>');
  process.exit(1);
}
const db = createDb(loadDatabaseUrl());
try {
  console.log(
    `requeued ${await requeueOutboxEvents(db, since)} events published since ${since.toISOString()}`,
  );
} finally {
  await db.destroy();
}
