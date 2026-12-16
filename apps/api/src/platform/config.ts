import { z } from 'zod';

const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  API_PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
  // Behind a load balancer set true so req.ip is the client, not the proxy (rate limits depend on it).
  TRUST_PROXY: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
  PAYMENT_PROVIDER: z.enum(['fake']).default('fake'),
  PAYMENT_WEBHOOK_SECRET: z.string().min(16).default('dev-only-webhook-secret'),
  SEAT_HOLD_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
  PAYMENT_RECONCILE_AFTER_SECONDS: z.coerce.number().int().min(30).default(300),
});

export type Config = z.infer<typeof ConfigSchema>;

/** Parses configuration once at startup. Fails fast on invalid or missing values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // The only provider so far is the fake one, which must never take real traffic.
  const parsed = ConfigSchema.refine((c) => c.NODE_ENV !== 'production', {
    error: 'No production payment provider is integrated yet; the fake one is development-only',
    path: ['PAYMENT_PROVIDER'],
  }).safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

/** For tools (migrations, seeds) that need only the database, not the full app config. */
export function loadDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return z.url().parse(env.DATABASE_URL);
}
