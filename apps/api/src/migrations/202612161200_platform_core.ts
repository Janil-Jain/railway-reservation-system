import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE EXTENSION IF NOT EXISTS btree_gist;
    CREATE EXTENSION IF NOT EXISTS pgcrypto;

    -- Client → API idempotency (booking-invariants.md §7).
    CREATE TABLE idempotency_keys (
      scope          text NOT NULL,
      key            uuid NOT NULL,
      request_hash   bytea NOT NULL,
      claim_token    uuid NOT NULL,          -- identifies the attempt currently owning the key
      status         text NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
      response_code  smallint,
      response_body  jsonb,
      locked_until   timestamptz NOT NULL,
      created_at     timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (scope, key),
      CHECK (status <> 'COMPLETED' OR response_code IS NOT NULL)
    );
    CREATE INDEX idempotency_keys_created_idx ON idempotency_keys (created_at);

    -- Transactional outbox (invariant I10).
    CREATE TABLE outbox_events (
      id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      event_id        uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
      aggregate_type  text NOT NULL,
      aggregate_id    text NOT NULL,
      event_type      text NOT NULL,
      payload         jsonb NOT NULL,
      created_at      timestamptz NOT NULL DEFAULT now(),
      published_at    timestamptz
    );
    CREATE INDEX outbox_events_unpublished_idx ON outbox_events (id) WHERE published_at IS NULL;
    CREATE INDEX outbox_events_published_idx ON outbox_events (published_at) WHERE published_at IS NOT NULL;

    -- Consumer-side dedupe: delivery is at-least-once, handling must be exactly-once in effect.
    CREATE TABLE consumed_events (
      consumer     text NOT NULL,
      event_id     uuid NOT NULL,
      consumed_at  timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (consumer, event_id)
    );
  `.execute(db);
}
