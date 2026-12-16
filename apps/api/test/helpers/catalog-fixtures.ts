import { randomUUID } from 'node:crypto';
import { standardBerths, type CreateTrainRequest } from '@railway/shared';
import type { FastifyInstance } from 'fastify';
import type { TestUser } from './auth.js';

/**
 * A three-stop overnight train used across catalog/inventory/booking tests:
 *   AAA 22:00 (day 0) → BBB arr 01:00, dep 01:10 (day +1) → CCC arr 06:00 (day +1)
 * Coaches: B1 (3A, 64 berths unless overridden), S1 (SL, 72).
 */
export function overnightTrain(overrides: Partial<CreateTrainRequest> = {}): CreateTrainRequest {
  return {
    number: '12951',
    name: 'Night Express',
    departureTime: '22:00',
    runsOn: [1, 2, 3, 4, 5, 6, 7],
    stops: [
      { stationCode: 'AAA', arrivalOffsetMin: null, departureOffsetMin: 0, distanceKm: 0 },
      { stationCode: 'BBB', arrivalOffsetMin: 180, departureOffsetMin: 190, distanceKm: 200 },
      { stationCode: 'CCC', arrivalOffsetMin: 480, departureOffsetMin: null, distanceKm: 500 },
    ],
    coaches: [
      { coachCode: 'B1', travelClass: '3A', berths: standardBerths('3A') },
      { coachCode: 'S1', travelClass: 'SL', berths: standardBerths('SL') },
    ],
    fares: [
      { travelClass: '3A', baseMinor: 5000, perKmMinor: 150 },
      { travelClass: 'SL', baseMinor: 2000, perKmMinor: 50 },
    ],
    ...overrides,
  };
}

export async function adminPost(
  app: FastifyInstance,
  admin: TestUser,
  url: string,
  payload: object,
  key: string = randomUUID(),
) {
  return app.inject({
    method: 'POST',
    url,
    payload,
    headers: { cookie: admin.cookie, 'idempotency-key': key },
  });
}

/** Creates stations AAA/BBB/CCC (if missing) and the train; returns nothing on success. */
export async function seedOvernightTrain(
  app: FastifyInstance,
  admin: TestUser,
  train: CreateTrainRequest = overnightTrain(),
): Promise<void> {
  for (const [code, name] of [
    ['AAA', 'Alpha Junction'],
    ['BBB', 'Bravo Central'],
    ['CCC', 'Charlie Terminus'],
  ] as const) {
    const res = await adminPost(app, admin, '/v1/admin/stations', { code, name });
    if (res.statusCode !== 201 && res.statusCode !== 409) throw new Error(res.body);
  }
  const res = await adminPost(app, admin, '/v1/admin/trains', train);
  if (res.statusCode !== 201) throw new Error(`create train failed: ${res.body}`);
}

export async function scheduleRuns(
  app: FastifyInstance,
  admin: TestUser,
  trainNumber: string,
  fromDate: string,
  toDate: string,
) {
  const res = await adminPost(app, admin, `/v1/admin/trains/${trainNumber}/runs`, {
    fromDate,
    toDate,
  });
  if (res.statusCode !== 201) throw new Error(`schedule failed: ${res.body}`);
  return res.json<{ created: { trainRunId: number; serviceDate: string }[] }>().created;
}
