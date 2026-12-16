import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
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
  `.execute(db);
}
