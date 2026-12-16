import { CamelCasePlugin, Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import pg from 'pg';
import type { PlatformTables } from './schema.js';

/**
 * Database schema type. Platform tables are declared here; each module adds its own tables via
 * declaration merging from its own `schema.ts`:
 *
 *   declare module '../../platform/db.js' { interface Database extends BookingTables {} }
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface Database extends PlatformTables {}

export type Db = Kysely<Database>;
export type Tx = Transaction<Database>;
/** Repository functions accept either; the caller decides the transaction boundary. */
export type DbOrTx = Kysely<Database>;

// Return BIGINT (int8) as JS number. Safe because ids and money stay far below 2^53;
// money() in @railway/shared rejects anything that is not a safe integer.
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number(v));
// Keep DATE as the 'YYYY-MM-DD' string: converting to a JS Date would shift it by the process time zone.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

export interface CreateDbOptions {
  maxConnections?: number;
  /** Called when an IDLE pooled connection fails (DB restart, failover, admin kill). */
  onIdleConnectionError?: (err: Error) => void;
}

export function createDb(connectionString: string, options: CreateDbOptions = {}): Db {
  const pool = new pg.Pool({
    connectionString,
    max: options.maxConnections ?? 10,
    // A runaway query must never hold seat locks indefinitely.
    options:
      '-c statement_timeout=5000 -c lock_timeout=3000 -c idle_in_transaction_session_timeout=10000',
  });
  // Without a listener, an idle connection dying (e.g. Postgres restart) emits an unhandled
  // 'error' event and crashes the process. The pool discards the broken client by itself.
  pool.on(
    'error',
    options.onIdleConnectionError ??
      ((err) => {
        console.error('idle Postgres connection failed', err);
      }),
  );
  return new Kysely<Database>({
    dialect: new PostgresDialect({ pool }),
    plugins: [new CamelCasePlugin()],
  });
}

export async function pingDb(db: Db): Promise<void> {
  await sql`select 1`.execute(db);
}

/** Serializes a value for a jsonb parameter. Explicit, because `pg` turns JS arrays into PG arrays. */
export function jsonb(value: unknown) {
  return sql`${JSON.stringify(value)}::jsonb`;
}
