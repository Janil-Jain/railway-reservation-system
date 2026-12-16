import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE users (
      id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email          text NOT NULL CHECK (email = lower(btrim(email)) AND email LIKE '%_@_%'),
      password_hash  text NOT NULL,
      full_name      text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 100),
      role           text NOT NULL DEFAULT 'PASSENGER' CHECK (role IN ('PASSENGER', 'ADMIN')),
      created_at     timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT users_email_key UNIQUE (email)
    );

    CREATE TABLE user_sessions (
      id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      token_hash  bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),  -- sha256; raw token never stored
      expires_at  timestamptz NOT NULL,
      revoked_at  timestamptz,
      created_at  timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX user_sessions_user_idx ON user_sessions (user_id);
    CREATE INDEX user_sessions_expires_idx ON user_sessions (expires_at);
  `.execute(db);
}
