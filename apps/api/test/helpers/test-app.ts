import { Redis } from 'ioredis';
import { buildApp } from '../../src/app.js';
import { FakePaymentProvider } from '../../src/modules/payments/index.js';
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
  const provider = new FakePaymentProvider('test-webhook-secret-0123456789');
  const app = await buildApp({ config, db: testDb.db, redis, paymentProvider: provider });
  return {
    app,
    db: testDb.db,
    dbUrl: testDb.url,
    provider,
    config,
    redis,
    close: async () => {
      await app.close();
      redis.disconnect();
      await testDb.drop();
    },
  };
}
