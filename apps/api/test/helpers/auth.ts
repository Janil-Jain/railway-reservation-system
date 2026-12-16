import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { promoteToAdmin } from '../../src/modules/identity/index.js';
import type { Db } from '../../src/platform/db.js';

export interface TestUser {
  email: string;
  cookie: string;
}

/** Registers a fresh user through the API and returns its session cookie. */
export async function signUp(
  app: FastifyInstance,
  db: Db,
  opts: { admin?: boolean } = {},
): Promise<TestUser> {
  const email = `t-${randomUUID()}@example.com`;
  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { email, password: 'test password 123', fullName: 'Test User' },
  });
  if (res.statusCode !== 201) throw new Error(`signUp failed: ${res.body}`);
  const sid = res.cookies.find((c) => c.name === 'sid')!.value;
  if (opts.admin) await promoteToAdmin(db, email);
  return { email, cookie: `sid=${sid}` };
}
