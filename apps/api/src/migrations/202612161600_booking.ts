import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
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
      UNIQUE (booking_id, seq),
      CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL))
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
  `.execute(db);
}
