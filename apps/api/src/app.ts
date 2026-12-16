import Fastify, { type FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import type { Config } from './platform/config.js';
import { pingDb, type Db } from './platform/db.js';

export interface AppDeps {
  config: Config;
  db: Db;
  redis: Redis;
}

/** Builds the HTTP app. No listening, no global state: tests call this directly. */
export async function buildApp({ config, db, redis }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: config.LOG_LEVEL, redact: ['req.headers.authorization'] },
    genReqId: (req) => (req.headers['x-request-id'] as string | undefined) ?? crypto.randomUUID(),
  });

  app.get('/health/live', () => ({ status: 'ok' }));

  app.get('/health/ready', async (_req, reply) => {
    const checks = await Promise.allSettled([pingDb(db), redis.ping()]);
    const [postgres, redisCheck] = checks.map((c) => (c.status === 'fulfilled' ? 'up' : 'down'));
    const ok = checks.every((c) => c.status === 'fulfilled');
    return reply
      .code(ok ? 200 : 503)
      .send({ status: ok ? 'ok' : 'degraded', postgres, redis: redisCheck });
  });

  // Modules register their routes here as they are built, e.g.:
  // await app.register(catalogRoutes, { prefix: '/v1' });

  return app;
}
