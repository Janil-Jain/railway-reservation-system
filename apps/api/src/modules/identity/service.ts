import type { LoginRequest, RegisterRequest, User } from '@railway/shared';
import type { Db } from '../../platform/db.js';
import type { FixedWindowLimit, RateLimiter } from '../../platform/rate-limit.js';
import { withTransaction } from '../../platform/tx.js';
import { hashPassword, hashSessionToken, newSessionToken, verifyPassword } from './credentials.js';
import { InvalidCredentialsError } from './errors.js';
import * as repo from './repository.js';

export interface IdentityDeps {
  db: Db;
  rateLimiter: RateLimiter;
  sessionTtlHours: number;
}

/** Failed logins per (email, client IP): stops guessing without letting others lock a user out. */
export const LOGIN_FAILURES_PER_CLIENT: FixedWindowLimit = {
  name: 'login-fail',
  max: 10,
  windowSeconds: 15 * 60,
};
/** Failed logins per client IP across all emails: stops password spraying. */
export const LOGIN_FAILURES_PER_IP: FixedWindowLimit = {
  name: 'login-fail-ip',
  max: 100,
  windowSeconds: 15 * 60,
};

export interface SignedIn {
  user: User;
  sessionToken: string;
}

export async function register(deps: IdentityDeps, input: RegisterRequest): Promise<SignedIn> {
  // Hash before opening the transaction: CPU-heavy work must not hold a connection.
  const passwordHash = await hashPassword(input.password);
  const sessionToken = newSessionToken();
  const user = await withTransaction(deps.db, async (tx) => {
    const created = await repo.insertUser(tx, {
      email: input.email,
      passwordHash,
      fullName: input.fullName,
    });
    await repo.insertSession(tx, {
      userId: created.id,
      tokenHash: hashSessionToken(sessionToken),
      ttlHours: deps.sessionTtlHours,
    });
    return created;
  });
  return { user, sessionToken };
}

export async function login(
  deps: IdentityDeps,
  input: LoginRequest,
  clientIp: string,
): Promise<SignedIn> {
  const perClient = `${input.email}|${clientIp}`;
  await deps.rateLimiter.assertAllowed(LOGIN_FAILURES_PER_CLIENT, perClient);
  await deps.rateLimiter.assertAllowed(LOGIN_FAILURES_PER_IP, clientIp);

  const found = await repo.findUserWithHashByEmail(deps.db, input.email);
  const passwordOk = await verifyPassword(found?.passwordHash, input.password);
  if (!found || !passwordOk) {
    await deps.rateLimiter.hit(LOGIN_FAILURES_PER_CLIENT, perClient);
    await deps.rateLimiter.hit(LOGIN_FAILURES_PER_IP, clientIp);
    throw new InvalidCredentialsError();
  }
  await deps.rateLimiter.reset(LOGIN_FAILURES_PER_CLIENT, perClient);

  const sessionToken = newSessionToken();
  await repo.insertSession(deps.db, {
    userId: found.id,
    tokenHash: hashSessionToken(sessionToken),
    ttlHours: deps.sessionTtlHours,
  });
  const user: User = {
    id: found.id,
    email: found.email,
    fullName: found.fullName,
    role: found.role,
  };
  return { user, sessionToken };
}

export async function logout(db: Db, sessionToken: string): Promise<void> {
  await repo.revokeSession(db, hashSessionToken(sessionToken));
}

export function authenticate(db: Db, sessionToken: string): Promise<User | undefined> {
  return repo.findUserBySession(db, hashSessionToken(sessionToken));
}
