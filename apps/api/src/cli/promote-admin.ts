// Usage: pnpm --filter @railway/api user:promote-admin -- someone@example.com
import { promoteToAdmin } from '../modules/identity/index.js';
import { loadDatabaseUrl } from '../platform/config.js';
import { createDb } from '../platform/db.js';

const email = process.argv[2];
if (!email) {
  console.error('usage: user:promote-admin <email>');
  process.exit(1);
}
const db = createDb(loadDatabaseUrl());
try {
  const ok = await promoteToAdmin(db, email);
  console.log(ok ? `${email} is now an admin` : `no user with email ${email}`);
  if (!ok) process.exitCode = 1;
} finally {
  await db.destroy();
}
