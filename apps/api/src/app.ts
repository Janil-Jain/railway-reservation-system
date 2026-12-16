import helmet from '@fastify/helmet';
import Fastify from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { Redis } from 'ioredis';
import type { Config } from './platform/config.js';
import { pingDb, type Db } from './platform/db.js';
import { registerProblemHandlers } from './platform/http/problem.js';

export interface AppDeps {
  config: Config;
  db: Db;
  redis: Redis;
}

const REQUEST_ID = /^[\w-]{1,64}$/;

/** Builds the HTTP app. No listening, no global state: tests call this directly. */
export async function buildApp({ config, db, redis }: AppDeps) {
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      redact: ['req.headers.authorization', 'req.headers.cookie'],
    },
    // Accept a caller's request id only if it is harmless to log; otherwise mint one.
    genReqId: (req) => {
      const inbound = req.headers['x-request-id'];
      return typeof inbound === 'string' && REQUEST_ID.test(inbound)
        ? inbound
        : crypto.randomUUID();
    },
    bodyLimit: 64 * 1024,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerProblemHandlers(app);
  await app.register(helmet);
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id);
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
  // await app.register(catalogRoutes({ db }), { prefix: '/v1' });

  return app;
}
