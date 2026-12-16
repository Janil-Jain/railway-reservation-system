import { randomUUID } from 'node:crypto';
import type { BerthType } from '@railway/shared';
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
