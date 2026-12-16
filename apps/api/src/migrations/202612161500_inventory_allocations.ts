import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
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
  `.execute(db);
}
