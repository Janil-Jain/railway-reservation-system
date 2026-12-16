/**
 * identity — public API. Accounts, sessions, roles.
 * Other modules use the guards and `currentUser`; they never read identity tables.
 */
import type { Db } from '../../platform/db.js';
import type { PeriodicTask } from '../../platform/periodic.js';
import { purgeSessions, setRole } from './repository.js';

export {
  currentUser,
  registerIdentity,
  requireAdmin,
  requireUser,
  type RegisterIdentityOptions,
} from './routes.js';

export function promoteToAdmin(db: Db, email: string): Promise<boolean> {
  return setRole(db, email.trim().toLowerCase(), 'ADMIN');
}

export function identityTasks(db: Db): PeriodicTask[] {
  return [{ name: 'session-purge', everyMs: 3_600_000, run: () => purgeSessions(db) }];
}
