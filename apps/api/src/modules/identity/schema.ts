import type { ColumnType, Generated } from 'kysely';
import type { UserRole } from '@railway/shared';

export interface UsersTable {
  id: Generated<string>;
  email: string;
  passwordHash: string;
  fullName: string;
  role: ColumnType<UserRole, UserRole | undefined, UserRole>;
  createdAt: ColumnType<Date, never, never>;
}

export interface UserSessionsTable {
  id: Generated<string>;
  userId: string;
  tokenHash: Buffer;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: ColumnType<Date, never, never>;
}

declare module '../../platform/db.js' {
  interface Database {
    users: UsersTable;
    userSessions: UserSessionsTable;
  }
}
