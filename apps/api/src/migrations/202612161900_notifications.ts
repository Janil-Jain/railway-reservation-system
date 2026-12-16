import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    -- Outgoing messages, written in the same transaction that consumes the domain event and sent
    -- later by the worker (never inside a transaction). One message per (event, kind).
    CREATE TABLE notifications (
      id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),   -- idempotency key at the sender
      event_id         uuid NOT NULL,
      kind             text NOT NULL,
      user_id          uuid NOT NULL REFERENCES users (id),
      recipient        text NOT NULL,
      subject          text NOT NULL,
      body             text NOT NULL,
      status           text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT', 'FAILED')),
      attempts         integer NOT NULL DEFAULT 0,
      next_attempt_at  timestamptz NOT NULL DEFAULT now(),
      last_error       text,
      created_at       timestamptz NOT NULL DEFAULT now(),
      sent_at          timestamptz,
      CONSTRAINT notifications_event_kind_key UNIQUE (event_id, kind),
      CHECK ((status = 'SENT') = (sent_at IS NOT NULL))
    );
    CREATE INDEX notifications_due_idx ON notifications (next_attempt_at) WHERE status = 'PENDING';
    CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
  `.execute(db);
}
