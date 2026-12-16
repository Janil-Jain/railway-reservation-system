import cookie from '@fastify/cookie';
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
import { createRateLimiter } from './platform/rate-limit.js';
import { bookingRoutes } from './modules/booking/index.js';
import { catalogRoutes } from './modules/catalog/index.js';
import { registerIdentity } from './modules/identity/index.js';
import { availableSeats, provisionRunSeats } from './modules/inventory/index.js';
import {
  FakePaymentProvider,
  paymentRoutes,
  redisStore,
  refundsForBookings,
  requestBookingRefund,
  type PaymentProvider,
} from './modules/payments/index.js';

export interface AppDeps {
  config: Config;
  db: Db;
  redis: Redis;
  /** Defaults to the configured provider; tests inject an in-memory fake. */
  paymentProvider?: PaymentProvider;
}

/** The configured payment provider (only the fake exists until a real gateway is integrated). */
export function createPaymentProvider(config: Config, redis: Redis): PaymentProvider {
  return new FakePaymentProvider(config.PAYMENT_WEBHOOK_SECRET, redisStore(redis));
}

const REQUEST_ID = /^[\w-]{1,64}$/;

/** Builds the HTTP app. No listening, no global state: tests call this directly. */
export async function buildApp({ config, db, redis, paymentProvider }: AppDeps) {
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
    trustProxy: config.TRUST_PROXY,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerProblemHandlers(app);
  await app.register(helmet);
  await app.register(cookie);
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

  // ── Modules (composition root: the only place modules are wired together) ──
  const rateLimiter = createRateLimiter(redis, app.log);
  // Identity first: its root-level hook resolves the session for every later route.
  await registerIdentity(app, {
    db,
    rateLimiter,
    sessionTtlHours: config.SESSION_TTL_HOURS,
    secureCookies: config.NODE_ENV === 'production',
  });
  await app.register(
    catalogRoutes({ db, provisionSeats: provisionRunSeats, availability: availableSeats }),
    { prefix: '/v1' },
  );
  await app.register(
    bookingRoutes({
      db,
      holdTtlSeconds: config.SEAT_HOLD_TTL_SECONDS,
      requestRefund: requestBookingRefund,
      refundsFor: refundsForBookings,
    }),
    {
      prefix: '/v1',
    },
  );
  await app.register(
    paymentRoutes({
      db,
      provider: paymentProvider ?? createPaymentProvider(config, redis),
      holdTtlSeconds: config.SEAT_HOLD_TTL_SECONDS,
      log: app.log,
      enableFakeCheckout: config.NODE_ENV !== 'production',
    }),
    { prefix: '/v1' },
  );

  return app;
}
