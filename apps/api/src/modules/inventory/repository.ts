import type { CoachInput } from '@railway/shared';
import { sql } from 'kysely';
import { jsonb, type DbOrTx } from '../../platform/db.js';
import './schema.js';

/**
 * Materializes one row per berth for each run, in a single statement whose parameter count does
 * not grow with the number of runs or berths.
 */
export async function insertRunSeats(
  db: DbOrTx,
  trainRunIds: readonly number[],
  coaches: readonly CoachInput[],
): Promise<void> {
  if (trainRunIds.length === 0) return;
  await sql`
    INSERT INTO run_seats (train_run_id, coach_code, seat_number, travel_class, berth_type)
    SELECT r.id, c.coach_code, (b ->> 'number')::smallint, c.travel_class, b ->> 'type'
    FROM unnest(${trainRunIds}::bigint[]) AS r (id)
    CROSS JOIN jsonb_to_recordset(${jsonb(
      coaches.map((c) => ({
        coach_code: c.coachCode,
        travel_class: c.travelClass,
        berths: c.berths,
      })),
    )}) AS c (coach_code text, travel_class text, berths jsonb)
    CROSS JOIN jsonb_array_elements(c.berths) AS b
  `.execute(db);
}
