import { Redis } from 'ioredis';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/platform/config.js';
import { createTestDb, type TestDb } from './test-db.js';
import { testRedisUrl } from './urls.js';

/**
 * A full app wired to a throwaway database. Call `app.ready()` after registering test-only routes.
 */
export async function createTestApp() {
  const testDb: TestDb = await createTestDb();
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: testDb.url,
    REDIS_URL: testRedisUrl(),
  });
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  const app = await buildApp({ config, db: testDb.db, redis });
  return {
    app,
    db: testDb.db,
    dbUrl: testDb.url,
    redis,
    close: async () => {
      await app.close();
      redis.disconnect();
      await testDb.drop();
    },
  };
}
