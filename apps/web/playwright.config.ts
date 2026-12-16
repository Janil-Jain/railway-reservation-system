import { defineConfig } from '@playwright/test';
import { API_PORT, apiEnv, WEB_PORT } from './e2e/env.js';

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  workers: 1,
  reporter: 'list',
  globalSetup: './e2e/global-setup.ts',
  use: { baseURL: `http://localhost:${String(WEB_PORT)}`, trace: 'off' },
  webServer: [
    {
      command: 'pnpm exec tsx src/main.ts',
      cwd: '../api',
      // webServer.env replaces the environment, so keep PATH etc.
      env: { ...(process.env as Record<string, string>), ...apiEnv },
      // Liveness, not readiness: the database is (re)created by globalSetup.
      url: `http://localhost:${String(API_PORT)}/health/live`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `pnpm exec vite --port ${String(WEB_PORT)} --strictPort`,
      env: {
        ...(process.env as Record<string, string>),
        VITE_API_TARGET: `http://localhost:${String(API_PORT)}`,
      },
      url: `http://localhost:${String(WEB_PORT)}`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
