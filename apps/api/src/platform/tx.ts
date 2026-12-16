import type { Db, Tx } from './db.js';
import { translatePgError } from './errors.js';

/**
 * Runs `fn` in a READ COMMITTED transaction. The outermost use case owns the transaction; anything
 * it calls receives `tx` and must never BEGIN/COMMIT itself. Postgres race errors (deadlock, lock
 * timeout, …) surface as ConcurrencyConflictError.
 *
 * Never call external services (payment provider, email) inside `fn`.
 */
export async function withTransaction<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await db.transaction().execute(fn);
  } catch (err) {
    throw translatePgError(err);
  }
}
