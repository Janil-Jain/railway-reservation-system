import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { UserResponse } from '@railway/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promoteToAdmin, requireAdmin } from '../../src/modules/identity/index.js';
import { createTestApp } from '../helpers/test-app.js';

const PASSWORD = 'correct horse battery';

describe('identity: registration, sessions and roles', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;

  beforeAll(async () => {
    t = await createTestApp();
    t.app.get('/test/admin-only', { preHandler: requireAdmin }, () => ({ ok: true }));
    await t.app.ready();
  });
  afterAll(() => t.close());

  const email = () => `user-${randomUUID()}@example.com`;
  const register = (body: object) =>
    t.app.inject({ method: 'POST', url: '/v1/auth/register', payload: body });
  const login = (body: object, ip = '10.0.0.1') =>
    t.app.inject({ method: 'POST', url: '/v1/auth/login', payload: body, remoteAddress: ip });
  const me = (cookie?: string) =>
    t.app.inject({ method: 'GET', url: '/v1/me', headers: cookie ? { cookie } : {} });
  const sessionCookie = (res: { cookies: { name: string; value: string }[] }) => {
    const c = res.cookies.find((x) => x.name === 'sid');
    if (!c) throw new Error('no session cookie');
    return `sid=${c.value}`;
  };

  it('registers a passenger, signs them in, and never exposes the password hash', async () => {
    const addr = email();
    const res = await register({ email: addr, password: PASSWORD, fullName: 'Asha Rao' });

    expect(res.statusCode).toBe(201);
    expect(res.json<unknown>()).toEqual({
      user: { id: expect.any(String), email: addr, fullName: 'Asha Rao', role: 'PASSENGER' },
    });
    const cookie = res.cookies.find((c) => c.name === 'sid')!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
    expect(res.body).not.toContain('argon2');

    const profile = await me(sessionCookie(res));
    expect(profile.statusCode).toBe(200);
    expect(profile.json<UserResponse>().user.email).toBe(addr);
  });

  it('normalizes emails and rejects duplicates case-insensitively', async () => {
    const addr = email();
    await register({ email: addr, password: PASSWORD, fullName: 'A' });
    const dup = await register({
      email: `  ${addr.toUpperCase()} `,
      password: PASSWORD,
      fullName: 'B',
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ code: 'EMAIL_TAKEN' });
  });

  it.each([
    ['short password', { password: 'short' }],
    ['overlong password', { password: 'x'.repeat(129) }],
    ['invalid email', { email: 'not-an-email' }],
    ['empty name', { fullName: '   ' }],
  ])('rejects invalid registration: %s', async (_case, override) => {
    const res = await register({ email: email(), password: PASSWORD, fullName: 'N', ...override });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('logs in with the right password and gives the same answer for wrong password and unknown email', async () => {
    const addr = email();
    await register({ email: addr, password: PASSWORD, fullName: 'L' });

    const ok = await login({ email: addr.toUpperCase(), password: PASSWORD });
    expect(ok.statusCode).toBe(200);
    expect((await me(sessionCookie(ok))).statusCode).toBe(200);

    const wrong = await login({ email: addr, password: 'wrong password!!' }, '10.0.0.2');
    const unknown = await login({ email: email(), password: PASSWORD }, '10.0.0.3');
    for (const res of [wrong, unknown]) {
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: 'INVALID_CREDENTIALS' });
    }
  });

  it('requires a valid session for /v1/me', async () => {
    expect((await me()).statusCode).toBe(401);
    const res = await me('sid=forged-token-value');
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('stores only a hash of the session token', async () => {
    const res = await register({ email: email(), password: PASSWORD, fullName: 'H' });
    const token = res.cookies.find((c) => c.name === 'sid')!.value;
    const { rows } = await sql<{ hashed: number; raw: number }>`
      SELECT count(*) FILTER (WHERE token_hash = digest(${token}, 'sha256')) AS hashed,
             count(*) FILTER (WHERE token_hash = convert_to(${token}, 'UTF8')) AS raw
      FROM user_sessions`.execute(t.db);
    expect(rows[0]).toEqual({ hashed: 1, raw: 0 });
  });

  it('revokes the session on logout', async () => {
    const res = await register({ email: email(), password: PASSWORD, fullName: 'O' });
    const cookie = sessionCookie(res);
    const out = await t.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { cookie } });
    expect(out.statusCode).toBe(204);
    expect(out.cookies.find((c) => c.name === 'sid')?.value).toBe('');
    expect((await me(cookie)).statusCode).toBe(401);
  });

  it('rejects expired sessions (expiry decided by database time)', async () => {
    const res = await register({ email: email(), password: PASSWORD, fullName: 'E' });
    const cookie = sessionCookie(res);
    await sql`UPDATE user_sessions SET expires_at = now() - interval '1 second'`.execute(t.db);
    expect((await me(cookie)).statusCode).toBe(401);
  });

  it('enforces the admin role', async () => {
    const addr = email();
    const res = await register({ email: addr, password: PASSWORD, fullName: 'Ad' });
    const cookie = sessionCookie(res);

    const denied = await t.app.inject({
      method: 'GET',
      url: '/test/admin-only',
      headers: { cookie },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toMatchObject({ code: 'FORBIDDEN' });

    expect(await promoteToAdmin(t.db, addr)).toBe(true);
    const allowed = await t.app.inject({
      method: 'GET',
      url: '/test/admin-only',
      headers: { cookie },
    });
    expect(allowed.statusCode).toBe(200);
  });

  it('rate-limits repeated failed logins per email and client', async () => {
    const addr = email();
    await register({ email: addr, password: PASSWORD, fullName: 'R' });
    const ip = '10.9.9.9';
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      statuses.push((await login({ email: addr, password: 'wrong password!!' }, ip)).statusCode);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    const limited = await login({ email: addr, password: PASSWORD }, ip);
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    expect(limited.json()).toMatchObject({ code: 'RATE_LIMITED' });

    // A different client is not locked out by someone else's guessing.
    expect((await login({ email: addr, password: PASSWORD }, '10.1.1.1')).statusCode).toBe(200);
  });
});
