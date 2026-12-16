import { randomUUID } from 'node:crypto';
import type { BerthType } from '@railway/shared';
import { sql } from 'kysely';
import type { Db } from '../../src/platform/db.js';
import { signUp } from './auth.js';
import { overnightTrain, scheduleRuns, seedOvernightTrain } from './catalog-fixtures.js';
import type { createTestApp } from './test-app.js';

/**
 * A run of a tiny train: coach B1 (3A) with `berths` berths, stops AAA(1) → BBB(2) → CCC(3).
 * Returns the run id. Each call creates a distinct train number.
 */
export async function tinyRun(
  t: Awaited<ReturnType<typeof createTestApp>>,
  berths: number,
  types: BerthType[] = ['LOWER'],
): Promise<number> {
  const admin = await signUp(t.app, t.db, { admin: true });
  const number = String(10000 + Math.floor(Math.random() * 89999));
  await seedOvernightTrain(
    t.app,
    admin,
    overnightTrain({
      number,
      coaches: [
        {
          coachCode: 'B1',
          travelClass: '3A',
          berths: Array.from({ length: berths }, (_, i) => ({
            number: i + 1,
            type: types[i % types.length]!,
          })),
        },
      ],
      fares: [{ travelClass: '3A', baseMinor: 5000, perKmMinor: 150 }],
    }),
  );
  const [run] = await scheduleRuns(t.app, admin, number, '2027-01-04', '2027-01-04');
  return run!.trainRunId;
}

export const passengers = (n: number) =>
  Array.from({ length: n }, () => ({ passengerId: randomUUID() }));

/**
 * Inserts a minimal booking (and its user and passengers) with the given ids so inventory-level
 * tests can hold seats without going through the booking module. Idempotent per bookingId.
 */
export async function stubBooking(
  db: Db,
  input: { bookingId: string; trainRunId: number; passengerIds: readonly string[] },
): Promise<void> {
  await sql`
    WITH u AS (
      INSERT INTO users (email, password_hash, full_name)
      VALUES (${`stub-${input.bookingId}@example.com`}, 'x', 'Stub')
      ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name
      RETURNING id
    )
    INSERT INTO bookings (id, pnr, user_id, train_run_id, travel_class, from_stop_seq, to_stop_seq,
                          train_number, from_station, to_station, boarding_at, status,
                          hold_expires_at, total_minor)
    SELECT ${input.bookingId}::uuid, (1000000000 + floor(random() * 8999999999))::bigint::text,
           u.id, ${input.trainRunId}, '3A', 1, 3, '00000', 'AAA', 'CCC', now(), 'HELD',
           now() + interval '10 minutes', 0
    FROM u
    ON CONFLICT (id) DO NOTHING`.execute(db);
  for (const [i, id] of input.passengerIds.entries()) {
    await sql`
      INSERT INTO booking_passengers (id, booking_id, seq, full_name, age, gender, fare_minor)
      VALUES (${id}::uuid, ${input.bookingId}::uuid, ${i + 1}, 'P', 30, 'X', 0)
      ON CONFLICT (id) DO NOTHING`.execute(db);
  }
}
