/** Shared settings for the end-to-end stack (its own database and ports; dev data is untouched). */
export const API_PORT = 3100;
export const WEB_PORT = 5174;
export const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgres://railway:railway@localhost:5432/railway_e2e';

export const apiEnv: Record<string, string> = {
  NODE_ENV: 'development',
  LOG_LEVEL: 'warn',
  API_PORT: String(API_PORT),
  DATABASE_URL: E2E_DATABASE_URL,
  REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
};
