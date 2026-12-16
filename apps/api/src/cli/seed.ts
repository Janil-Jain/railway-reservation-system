// Demo catalog for local development: stations, two trains and 60 days of runs.
// Idempotent: safe to run repeatedly. Usage: pnpm db:seed
import { standardBerths, type CreateTrainRequest, type TravelClass } from '@railway/shared';

import { provisionRunSeats } from '../modules/inventory/index.js';
import { loadDatabaseUrl } from '../platform/config.js';
import { createDb } from '../platform/db.js';
import { AppError } from '../platform/errors.js';
import { withTransaction } from '../platform/tx.js';
import * as catalog from '../modules/catalog/index.js';

const STATIONS = [
  ['NDLS', 'New Delhi'],
  ['CNB', 'Kanpur Central'],
  ['PRYJ', 'Prayagraj Junction'],
  ['BSB', 'Varanasi Junction'],
  ['MMCT', 'Mumbai Central'],
  ['ST', 'Surat'],
  ['BRC', 'Vadodara Junction'],
  ['ADI', 'Ahmedabad Junction'],
] as const;

const coaches = (spec: [TravelClass, string[]][]) =>
  spec.flatMap(([cls, codes]) =>
    codes.map((coachCode) => ({ coachCode, travelClass: cls, berths: standardBerths(cls) })),
  );

const TRAINS: CreateTrainRequest[] = [
  {
    number: '12560',
    name: 'Shiv Ganga Express',
    departureTime: '20:05',
    runsOn: [1, 2, 3, 4, 5, 6, 7],
    stops: [
      { stationCode: 'NDLS', arrivalOffsetMin: null, departureOffsetMin: 0, distanceKm: 0 },
      { stationCode: 'CNB', arrivalOffsetMin: 285, departureOffsetMin: 295, distanceKm: 440 },
      { stationCode: 'PRYJ', arrivalOffsetMin: 445, departureOffsetMin: 455, distanceKm: 634 },
      { stationCode: 'BSB', arrivalOffsetMin: 610, departureOffsetMin: null, distanceKm: 764 },
    ],
    coaches: coaches([
      ['1A', ['H1']],
      ['2A', ['A1', 'A2']],
      ['3A', ['B1', 'B2', 'B3']],
      ['SL', ['S1', 'S2', 'S3', 'S4']],
    ]),
    fares: [
      { travelClass: '1A', baseMinor: 30_000, perKmMinor: 450 },
      { travelClass: '2A', baseMinor: 20_000, perKmMinor: 270 },
      { travelClass: '3A', baseMinor: 15_000, perKmMinor: 190 },
      { travelClass: 'SL', baseMinor: 5_000, perKmMinor: 70 },
    ],
  },
  {
    number: '12009',
    name: 'Mumbai Ahmedabad Shatabdi',
    departureTime: '06:20',
    runsOn: [1, 2, 3, 4, 5, 6],
    stops: [
      { stationCode: 'MMCT', arrivalOffsetMin: null, departureOffsetMin: 0, distanceKm: 0 },
      { stationCode: 'ST', arrivalOffsetMin: 175, departureOffsetMin: 180, distanceKm: 263 },
      { stationCode: 'BRC', arrivalOffsetMin: 275, departureOffsetMin: 280, distanceKm: 392 },
      { stationCode: 'ADI', arrivalOffsetMin: 370, departureOffsetMin: null, distanceKm: 492 },
    ],
    coaches: coaches([['CC', ['C1', 'C2', 'C3', 'C4']]]),
    fares: [{ travelClass: 'CC', baseMinor: 20_000, perKmMinor: 180 }],
  },
];

const ignoreExists = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (err) {
    if (!(err instanceof AppError && err.code.endsWith('_EXISTS'))) throw err;
  }
};

const db = createDb(loadDatabaseUrl());
try {
  for (const [code, name] of STATIONS) {
    await ignoreExists(() =>
      withTransaction(db, (tx) =>
        catalog.createStation(tx, { code, name, timezone: 'Asia/Kolkata' }),
      ),
    );
  }
  const today = new Date();
  const from = today.toISOString().slice(0, 10);
  const to = new Date(today.getTime() + 60 * 86_400_000).toISOString().slice(0, 10);
  for (const train of TRAINS) {
    await ignoreExists(() => withTransaction(db, (tx) => catalog.createTrain(tx, train)));
    const created = await withTransaction(db, (tx) =>
      catalog.scheduleRuns(tx, train.number, { fromDate: from, toDate: to }, provisionRunSeats),
    );
    console.log(`${train.number} ${train.name}: ${created.length} new runs (${from} … ${to})`);
  }
} finally {
  await db.destroy();
}
