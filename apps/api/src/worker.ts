/**
 * Background worker entrypoint: same codebase as the API, separate process.
 * Every task must be idempotent and safe to run concurrently with itself (several workers may run).
 */
import { pino } from 'pino';
import { loadConfig } from './platform/config.js';
import { createDb } from './platform/db.js';
import { createRedis } from './platform/redis.js';
import { createPaymentProvider } from './app.js';
import { bookingTasks } from './modules/booking/index.js';
import { paymentTasks } from './modules/payments/index.js';
import { identityTasks } from './modules/identity/index.js';
import { startWorker } from './worker/runtime.js';

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL, base: { process: 'worker' } });
const db = createDb(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const paymentsDeps = {
  db,
  provider: createPaymentProvider(config, redis),
  holdTtlSeconds: config.SEAT_HOLD_TTL_SECONDS,
  log,
};
const worker = startWorker({
  db,
  redis: { url: config.REDIS_URL, maxRetriesPerRequest: null },
  log,
  handlers: [],
  tasks: [
    ...identityTasks(db),
    ...bookingTasks(db),
    ...paymentTasks(paymentsDeps, config.PAYMENT_RECONCILE_AFTER_SECONDS),
  ],
});
log.info('worker started');

const shutdown = async (signal: string) => {
  log.info({ signal }, 'worker shutting down');
  await worker.stop();
  await db.destroy();
  redis.disconnect();
  process.exit(0);
};
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
