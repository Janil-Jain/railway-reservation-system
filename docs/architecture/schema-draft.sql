-- Target schema (draft). NOT a migration: each module's milestone turns its section into
-- forward-only migrations under apps/api/src/migrations. Validated against PostgreSQL 16.
-- Conventions: snake_case, uuid PKs (gen_random_uuid) for externally visible rows, bigint identity
-- for internal high-volume rows, timestamptz everywhere, money as bigint minor units + currency.

CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ───────────────────────────── identity ─────────────────────────────
CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          text NOT NULL CHECK (email = lower(btrim(email)) AND email LIKE '%_@_%'),  -- stored normalized
  password_hash  text NOT NULL,                                                          -- argon2id
  full_name      text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 100),
  role           text NOT NULL DEFAULT 'PASSENGER' CHECK (role IN ('PASSENGER', 'ADMIN')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_key UNIQUE (email)
);

CREATE TABLE user_sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash  bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),  -- sha256 of the cookie token
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_sessions_user_idx ON user_sessions (user_id);
CREATE INDEX user_sessions_expires_idx ON user_sessions (expires_at);

-- ───────────────────────────── catalog ──────────────────────────────
CREATE TABLE stations (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code      text NOT NULL CHECK (code ~ '^[A-Z]{2,5}$'),
  name      text NOT NULL,
  timezone  text NOT NULL DEFAULT 'Asia/Kolkata',
  CONSTRAINT stations_code_key UNIQUE (code)
);

CREATE TABLE trains (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  number          text NOT NULL CHECK (number ~ '^[0-9]{5}$'),
  name            text NOT NULL,
  departure_time  time NOT NULL,      -- local time at the origin station
  runs_on         smallint[] NOT NULL CHECK (
                    cardinality(runs_on) BETWEEN 1 AND 7 AND runs_on <@ ARRAY[1,2,3,4,5,6,7]::smallint[]),
  CONSTRAINT trains_number_key UNIQUE (number)
);

CREATE TABLE train_stops (
  train_id              bigint NOT NULL REFERENCES trains (id),
  stop_seq              smallint NOT NULL CHECK (stop_seq >= 1),
  station_id            bigint NOT NULL REFERENCES stations (id),
  arrival_offset_min    integer CHECK (arrival_offset_min >= 0),    -- NULL at origin
  departure_offset_min  integer CHECK (departure_offset_min >= 0),  -- NULL at destination
  distance_km           integer NOT NULL CHECK (distance_km >= 0),
  PRIMARY KEY (train_id, stop_seq),
  UNIQUE (train_id, station_id),
  CHECK (arrival_offset_min IS NOT NULL OR departure_offset_min IS NOT NULL),
  CHECK (departure_offset_min IS NULL OR arrival_offset_min IS NULL
         OR departure_offset_min >= arrival_offset_min)
);
CREATE INDEX train_stops_station_idx ON train_stops (station_id);

CREATE TABLE coach_layouts (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  train_id      bigint NOT NULL REFERENCES trains (id),
  coach_code    text NOT NULL,
  travel_class  text NOT NULL CHECK (travel_class IN ('1A', '2A', '3A', 'SL', 'CC', '2S')),
  berths        jsonb NOT NULL CHECK (jsonb_typeof(berths) = 'array' AND jsonb_array_length(berths) > 0),
  UNIQUE (train_id, coach_code)
);

CREATE TABLE fare_rules (
  train_id      bigint NOT NULL REFERENCES trains (id),
  travel_class  text NOT NULL,
  base_minor    bigint NOT NULL CHECK (base_minor >= 0),
  per_km_minor  bigint NOT NULL CHECK (per_km_minor >= 0),
  currency      char(3) NOT NULL DEFAULT 'INR',
  PRIMARY KEY (train_id, travel_class)
);

CREATE TABLE train_runs (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  train_id          bigint NOT NULL REFERENCES trains (id),
  service_date      date NOT NULL,            -- origin departure date, origin station's time zone
  departs_at        timestamptz NOT NULL,     -- origin departure instant
  booking_opens_at  timestamptz NOT NULL,
  status            text NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED', 'CANCELLED')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT train_runs_train_date_key UNIQUE (train_id, service_date),
  CHECK (booking_opens_at < departs_at)
);
CREATE INDEX train_runs_service_date_idx ON train_runs (service_date);

-- ──────────────────────────── inventory ─────────────────────────────
-- Owned by the inventory module. Seats are materialized per run from coach_layouts, so later
-- layout edits never change the inventory of runs already on sale.
CREATE TABLE run_seats (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  train_run_id  bigint NOT NULL REFERENCES train_runs (id),
  coach_code    text NOT NULL,
  seat_number   smallint NOT NULL CHECK (seat_number >= 1),
  travel_class  text NOT NULL CHECK (travel_class IN ('1A', '2A', '3A', 'SL', 'CC', '2S')),
  berth_type    text NOT NULL CHECK (berth_type IN
                  ('LOWER', 'MIDDLE', 'UPPER', 'SIDE_LOWER', 'SIDE_UPPER', 'WINDOW', 'MIDDLE_SEAT', 'AISLE')),
  UNIQUE (train_run_id, coach_code, seat_number)
);
CREATE INDEX run_seats_run_class_idx ON run_seats (train_run_id, travel_class);

CREATE TABLE seat_allocations (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  train_run_id     bigint NOT NULL REFERENCES train_runs (id),  -- denormalized for per-run scans
  run_seat_id      bigint NOT NULL REFERENCES run_seats (id),
  travel_class     text NOT NULL,                                -- denormalized for lazy release
  segment          int4range NOT NULL,                           -- [from_stop_seq, to_stop_seq)
  booking_id       uuid NOT NULL,     -- FK to bookings added by the booking migration (M5)
  passenger_id     uuid NOT NULL,     -- FK to booking_passengers added by the booking migration
  status           text NOT NULL CHECK (status IN ('HELD', 'CONFIRMED', 'RELEASED')),
  expires_at       timestamptz,
  released_reason  text CHECK (released_reason IN
                     ('HOLD_EXPIRED', 'ABANDONED', 'CANCELLED', 'RUN_CANCELLED', 'REALLOCATED')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT isempty(segment) AND lower(segment) >= 1 AND NOT lower_inf(segment) AND NOT upper_inf(segment)),
  CHECK (status <> 'HELD' OR expires_at IS NOT NULL),
  CHECK ((status = 'RELEASED') = (released_reason IS NOT NULL)),
  -- Invariant I1: a seat is never held/sold twice for overlapping segments of one run.
  CONSTRAINT seat_allocations_no_overlap
    EXCLUDE USING gist (run_seat_id WITH =, segment WITH &&) WHERE (status IN ('HELD', 'CONFIRMED'))
);
CREATE INDEX seat_allocations_active_idx
  ON seat_allocations (train_run_id, travel_class) WHERE status IN ('HELD', 'CONFIRMED');
CREATE INDEX seat_allocations_booking_idx ON seat_allocations (booking_id);

-- ───────────────────────────── booking ──────────────────────────────
CREATE TABLE bookings (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pnr              char(10) NOT NULL CHECK (pnr ~ '^[1-9][0-9]{9}$'),
  user_id          uuid NOT NULL REFERENCES users (id),
  train_run_id     bigint NOT NULL REFERENCES train_runs (id),
  travel_class     text NOT NULL,
  from_stop_seq    smallint NOT NULL,
  to_stop_seq      smallint NOT NULL,
  -- Snapshots taken at booking time (immutable facts for display, policies and audits).
  train_number     text NOT NULL,
  from_station     text NOT NULL,
  to_station       text NOT NULL,
  boarding_at      timestamptz NOT NULL,
  status           text NOT NULL CHECK (status IN
                     ('HELD', 'CONFIRMED', 'PARTIALLY_CANCELLED', 'CANCELLED', 'EXPIRED', 'ABANDONED')),
  hold_expires_at  timestamptz,
  total_minor      bigint NOT NULL CHECK (total_minor >= 0),
  currency         char(3) NOT NULL DEFAULT 'INR',
  version          integer NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  confirmed_at     timestamptz,
  CONSTRAINT bookings_pnr_key UNIQUE (pnr),
  CHECK (from_stop_seq >= 1 AND from_stop_seq < to_stop_seq),
  CHECK ((status = 'HELD') = (hold_expires_at IS NOT NULL)),   -- only a HELD booking can expire
  CHECK ((status IN ('CONFIRMED', 'PARTIALLY_CANCELLED', 'CANCELLED')) = (confirmed_at IS NOT NULL))
);
CREATE INDEX bookings_user_idx ON bookings (user_id, created_at DESC);
CREATE INDEX bookings_held_expiry_idx ON bookings (hold_expires_at) WHERE status = 'HELD';

CREATE TABLE booking_passengers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id       uuid NOT NULL REFERENCES bookings (id),
  seq              smallint NOT NULL CHECK (seq BETWEEN 1 AND 6),
  full_name        text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 100),
  age              smallint NOT NULL CHECK (age BETWEEN 0 AND 125),
  gender           text NOT NULL CHECK (gender IN ('M', 'F', 'X')),
  berth_preference text,
  fare_minor       bigint NOT NULL CHECK (fare_minor >= 0),   -- snapshot of the fare charged
  status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CANCELLED')),
  cancelled_at     timestamptz,
  refund_minor     bigint CHECK (refund_minor >= 0 AND refund_minor <= fare_minor),  -- set when cancelled
  UNIQUE (booking_id, seq),
  CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL)),
  CONSTRAINT booking_passengers_refund_iff_cancelled CHECK ((status = 'CANCELLED') = (refund_minor IS NOT NULL))
);

-- Append-only audit trail of every status change (invariant I8).
CREATE TABLE booking_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  booking_id   uuid NOT NULL REFERENCES bookings (id),
  from_status  text,
  to_status    text NOT NULL,
  reason       text,
  actor        text NOT NULL,         -- 'user:<id>', 'system:hold-sweeper', …
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX booking_events_booking_idx ON booking_events (booking_id, id);

-- Allocations must belong to a real booking and passenger.
ALTER TABLE seat_allocations
  ADD CONSTRAINT seat_allocations_booking_fk FOREIGN KEY (booking_id) REFERENCES bookings (id),
  ADD CONSTRAINT seat_allocations_passenger_fk FOREIGN KEY (passenger_id) REFERENCES booking_passengers (id);

-- ───────────────────────────── payments ─────────────────────────────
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

-- ───────────────────────────── platform ─────────────────────────────
CREATE TABLE idempotency_keys (
  scope          text NOT NULL,                -- e.g. 'user:<uuid>:POST /v1/bookings'
  key            uuid NOT NULL,
  request_hash   bytea NOT NULL,
  status         text NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
  response_code  smallint,
  response_body  jsonb,
  locked_until   timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, key)
);
CREATE INDEX idempotency_keys_created_idx ON idempotency_keys (created_at);  -- TTL purge (24h)

CREATE TABLE outbox_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id        uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),  -- consumers dedupe on this
  aggregate_type  text NOT NULL,
  aggregate_id    text NOT NULL,
  event_type      text NOT NULL,
  payload         jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz
);
CREATE INDEX outbox_events_unpublished_idx ON outbox_events (id) WHERE published_at IS NULL;
