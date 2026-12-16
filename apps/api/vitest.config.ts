import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // Integration tests share one Postgres server; each file gets its own database.
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
