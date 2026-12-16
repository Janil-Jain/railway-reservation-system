export function baseTestUrl(): string {
  return process.env.TEST_DATABASE_URL ?? 'postgres://railway:railway@localhost:5432/railway_test';
}

export function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

/** Maintenance connection used to create and drop databases. */
export function adminUrl(): string {
  return withDatabase(baseTestUrl(), 'postgres');
}

export function testRedisUrl(): string {
  return process.env.REDIS_URL ?? 'redis://localhost:6379';
}
