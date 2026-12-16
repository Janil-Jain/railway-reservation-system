import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { createRedis } from '../src/platform/redis.js';
import { createTestDb } from './helpers/test-db.js';

describe('health endpoints (real Postgres + Redis)', () => {
  let app: FastifyInstance;
  let redis: Redis;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    const testDb = await createTestDb();
    drop = testDb.drop;
    const config = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: testDb.url,
      REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
    });
    redis = createRedis(config.REDIS_URL);
    app = await buildApp({ config, db: testDb.db, redis });
  });

  afterAll(async () => {
    await app.close();
    redis.disconnect();
    await drop();
  });

  it('reports liveness', async () => {
    const res = await app.inject({ method: 'GET', url: '/health/live' });
    expect(res.statusCode).toBe(200);
  });

  it('reports readiness when Postgres and Redis are reachable', async () => {
    const res = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(res.json()).toEqual({ status: 'ok', postgres: 'up', redis: 'up' });
  });
});
