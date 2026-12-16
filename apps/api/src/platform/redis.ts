import { Redis } from 'ioredis';

/**
 * Redis is used for caching, rate limiting and job queues only.
 * It is NEVER the source of truth for seat holds, bookings or payments.
 */
export function createRedis(url: string): Redis {
  return new Redis(url, { maxRetriesPerRequest: null, lazyConnect: false });
}
