import { sql } from 'kysely';
import type { User, UserRole } from '@railway/shared';
import type { DbOrTx } from '../../platform/db.js';
import { translatePgError } from '../../platform/errors.js';
import { EmailTakenError } from './errors.js';
import './schema.js';

const userColumns = ['id', 'email', 'fullName', 'role'] as const;

export async function insertUser(
  db: DbOrTx,
  input: { email: string; passwordHash: string; fullName: string },
): Promise<User> {
  try {
    return await db
      .insertInto('users')
      .values(input)
      .returning(userColumns)
      .executeTakeFirstOrThrow();
  } catch (err) {
    throw translatePgError(err, { users_email_key: () => new EmailTakenError() });
  }
}

export function findUserWithHashByEmail(db: DbOrTx, email: string) {
  return db
    .selectFrom('users')
    .select([...userColumns, 'passwordHash'])
    .where('email', '=', email)
    .executeTakeFirst();
}

export async function insertSession(
  db: DbOrTx,
  input: { userId: string; tokenHash: Buffer; ttlHours: number },
): Promise<void> {
  await db
    .insertInto('userSessions')
    .values({
      userId: input.userId,
      tokenHash: input.tokenHash,
      expiresAt: sql<Date>`now() + make_interval(hours => ${input.ttlHours})`,
      revokedAt: null,
    })
    .execute();
}

/** The session's user if the session exists, is not revoked, and has not expired (DB clock). */
export function findUserBySession(db: DbOrTx, tokenHash: Buffer): Promise<User | undefined> {
  return db
    .selectFrom('userSessions as s')
    .innerJoin('users as u', 'u.id', 's.userId')
    .select(['u.id', 'u.email', 'u.fullName', 'u.role'])
    .where('s.tokenHash', '=', tokenHash)
    .where('s.revokedAt', 'is', null)
    .where('s.expiresAt', '>', sql<Date>`now()`)
    .executeTakeFirst();
}

export async function revokeSession(db: DbOrTx, tokenHash: Buffer): Promise<void> {
  await db
    .updateTable('userSessions')
    .set({ revokedAt: sql<Date>`now()` })
    .where('tokenHash', '=', tokenHash)
    .where('revokedAt', 'is', null)
    .execute();
}

export async function setRole(db: DbOrTx, email: string, role: UserRole): Promise<boolean> {
  const res = await db
    .updateTable('users')
    .set({ role })
    .where('email', '=', email)
    .executeTakeFirst();
  return res.numUpdatedRows === 1n;
}

/** Removes sessions that expired or were revoked more than `keepDays` ago. */
export async function purgeSessions(db: DbOrTx, keepDays = 30): Promise<number> {
  const cutoff = sql<Date>`now() - make_interval(days => ${keepDays})`;
  const res = await db
    .deleteFrom('userSessions')
    .where((eb) => eb.or([eb('expiresAt', '<', cutoff), eb('revokedAt', '<', cutoff)]))
    .executeTakeFirst();
  return Number(res.numDeletedRows);
}
