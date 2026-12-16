import { execSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { apiEnv, E2E_DATABASE_URL } from './env.js';

const apiDir = fileURLToPath(new URL('../../api', import.meta.url));

/** Fresh database (migrated + demo catalog) and a background worker for the run. */
export default async function globalSetup() {
  const admin = new URL(E2E_DATABASE_URL);
  const dbName = admin.pathname.slice(1);
  admin.pathname = '/postgres';
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await client.query(`CREATE DATABASE ${dbName}`);
  await client.end();

  const env = { ...process.env, ...apiEnv };
  execSync('pnpm exec tsx src/cli/migrate.ts', { cwd: apiDir, env, stdio: 'inherit' });
  execSync('pnpm exec tsx src/cli/seed.ts', { cwd: apiDir, env, stdio: 'inherit' });

  // The worker confirms payments (webhook inbox) and expires holds; tests depend on both.
  const worker = spawn('pnpm', ['exec', 'tsx', 'src/worker.ts'], {
    cwd: apiDir,
    env,
    stdio: 'ignore',
    detached: true,
  });
  return () => {
    if (worker.pid) process.kill(-worker.pid, 'SIGTERM');
  };
}
