import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { AppError } from './errors.js';

export class RateLimitedError extends AppError {
  constructor(retryAfterSeconds: number) {
    super('RATE_LIMITED', 'Too many attempts; try again later', 429, { retryAfterSeconds });
  }
}

export interface FixedWindowLimit {
  /** Distinct namespace, e.g. 'login-fail'. */
  name: string;
  max: number;
  windowSeconds: number;
}

/**
 * Fixed-window counters in Redis. Rate limiting is protective, not a correctness mechanism, so on
 * Redis failure it fails OPEN (logs and allows) rather than taking the feature down.
 */
export function createRateLimiter(redis: Redis, log: Pick<Logger, 'warn'>) {
  const k = (limit: FixedWindowLimit, subject: string) => `rl:${limit.name}:${subject}`;

  return {
    /** Throws RateLimitedError if `subject` has already used up its window. */
    async assertAllowed(limit: FixedWindowLimit, subject: string): Promise<void> {
      try {
        const key = k(limit, subject);
        const [count, ttl] = await Promise.all([redis.get(key), redis.ttl(key)]);
        if (count !== null && Number(count) >= limit.max) {
          throw new RateLimitedError(ttl > 0 ? ttl : limit.windowSeconds);
        }
      } catch (err) {
        if (err instanceof RateLimitedError) throw err;
        log.warn({ err, limit: limit.name }, 'rate limiter unavailable; allowing request');
      }
    },

    async hit(limit: FixedWindowLimit, subject: string): Promise<void> {
      try {
        const key = k(limit, subject);
        // NX: the window starts at the first hit and is not extended by later ones.
        await redis.multi().incr(key).expire(key, limit.windowSeconds, 'NX').exec();
      } catch (err) {
        log.warn({ err, limit: limit.name }, 'rate limiter unavailable; hit not recorded');
      }
    },

    async reset(limit: FixedWindowLimit, subject: string): Promise<void> {
      try {
        await redis.del(k(limit, subject));
      } catch (err) {
        log.warn({ err, limit: limit.name }, 'rate limiter unavailable; reset skipped');
      }
    },
  };
}

export type RateLimiter = ReturnType<typeof createRateLimiter>;
