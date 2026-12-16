import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE payment_intents (
      id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),  -- also our idempotency key at the provider
      booking_id       uuid NOT NULL REFERENCES bookings (id),
      provider         text NOT NULL,
      provider_ref     text,
      checkout_url     text,
      amount_minor     bigint NOT NULL CHECK (amount_minor > 0),
      currency         char(3) NOT NULL,
      status           text NOT NULL CHECK (status IN ('CREATED', 'PENDING', 'SUCCEEDED', 'FAILED')),
      -- This payment is the one that paid for the booking (at most one per booking, see index).
      applied          boolean NOT NULL DEFAULT false,
      -- Captured but could not be applied automatically (e.g. amount mismatch): operators must act.
      needs_review     boolean NOT NULL DEFAULT false,
      last_checked_at  timestamptz,
      created_at       timestamptz NOT NULL DEFAULT now(),
      updated_at       timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT payment_intents_provider_ref_key UNIQUE (provider, provider_ref),
      CHECK (NOT applied OR status = 'SUCCEEDED')
    );
    -- A booking is paid by at most one payment; any other captured payment must be refunded.
    CREATE UNIQUE INDEX payment_intents_one_applied_per_booking
      ON payment_intents (booking_id) WHERE applied;
    -- At most one payment in flight per booking (prevents accidental double charges).
    CREATE UNIQUE INDEX payment_intents_one_open_per_booking
      ON payment_intents (booking_id) WHERE status IN ('CREATED', 'PENDING');
    CREATE INDEX payment_intents_unsettled_idx
      ON payment_intents (created_at) WHERE status IN ('CREATED', 'PENDING');

    CREATE TABLE payment_webhook_inbox (
      id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      provider           text NOT NULL,
      provider_event_id  text NOT NULL,
      payload            jsonb NOT NULL,
      received_at        timestamptz NOT NULL DEFAULT now(),
      processed_at       timestamptz,
      attempts           integer NOT NULL DEFAULT 0,
      last_error         text,
      CONSTRAINT payment_webhook_inbox_event_key UNIQUE (provider, provider_event_id)
    );
    CREATE INDEX payment_webhook_inbox_pending_idx
      ON payment_webhook_inbox (received_at) WHERE processed_at IS NULL;

    CREATE TABLE refunds (
      id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),  -- idempotency key at the provider
      payment_intent_id  uuid NOT NULL REFERENCES payment_intents (id),
      booking_id         uuid NOT NULL REFERENCES bookings (id),
      amount_minor       bigint NOT NULL CHECK (amount_minor > 0),
      reason             text NOT NULL CHECK (reason IN ('PASSENGER_CANCELLED', 'LATE_PAYMENT_NO_INVENTORY',
                           'DUPLICATE_PAYMENT', 'RUN_CANCELLED', 'MANUAL')),
      status             text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED')),
      provider_ref       text,
      attempts           integer NOT NULL DEFAULT 0,
      next_attempt_at    timestamptz NOT NULL DEFAULT now(),
      last_error         text,
      created_at         timestamptz NOT NULL DEFAULT now(),
      updated_at         timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX refunds_due_idx ON refunds (next_attempt_at) WHERE status = 'PENDING';
    CREATE INDEX refunds_intent_idx ON refunds (payment_intent_id);
    -- Automatic whole-payment refunds happen at most once per payment.
    CREATE UNIQUE INDEX refunds_one_automatic_per_intent
      ON refunds (payment_intent_id) WHERE reason IN ('LATE_PAYMENT_NO_INVENTORY', 'DUPLICATE_PAYMENT');
  `.execute(db);
}
