import { sql } from 'kysely';
import type { SearchResponse } from '@railway/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveJourney } from '../../src/modules/catalog/index.js';
import { signUp } from '../helpers/auth.js';
import { scheduleRuns, seedOvernightTrain } from '../helpers/catalog-fixtures.js';
import { createTestApp } from '../helpers/test-app.js';

describe('search and journey resolution', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let runId: number;

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await signUp(t.app, t.db, { admin: true });
    await seedOvernightTrain(t.app, admin);
    const runs = await scheduleRuns(t.app, admin, '12951', '2027-01-04', '2027-01-06');
    runId = runs[0]!.trainRunId; // leaves AAA 2027-01-04 22:00 IST
  });
  afterAll(() => t.close());

  const search = async (from: string, to: string, date: string) => {
    const res = await t.app.inject({
      method: 'GET',
      url: `/v1/search?from=${from}&to=${to}&date=${date}`,
    });
    expect(res.statusCode).toBe(200);
    return res.json<SearchResponse>().results;
  };

  it('finds the train between origin and destination with fares by class', async () => {
    const results = await search('aaa', 'CCC', '2027-01-04');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      trainRunId: runId,
      trainNumber: '12951',
      from: { code: 'AAA', stopSeq: 1, departsAt: '2027-01-04T16:30:00.000Z' },
      to: { code: 'CCC', stopSeq: 3, arrivesAt: '2027-01-05T00:30:00.000Z' },
      durationMinutes: 480,
      distanceKm: 500,
      classes: [
        { travelClass: '3A', fareMinor: 5000 + 150 * 500, currency: 'INR', available: 64 },
        { travelClass: 'SL', fareMinor: 2000 + 50 * 500, currency: 'INR', available: 72 },
      ],
    });
  });

  it('uses the boarding station’s local date: BBB is reached after midnight', async () => {
    // Leaves AAA 2027-01-04 22:00 IST, departs BBB 2027-01-05 01:10 IST.
    const onFifth = await search('BBB', 'CCC', '2027-01-05');
    expect(onFifth.map((r) => r.trainRunId)).toContain(runId);
    const onFourth = await search('BBB', 'CCC', '2027-01-04');
    expect(onFourth.map((r) => r.trainRunId)).not.toContain(runId);
    expect(onFifth.find((r) => r.trainRunId === runId)).toMatchObject({
      distanceKm: 300,
      durationMinutes: 290,
      from: { departsAt: '2027-01-04T19:40:00.000Z' },
    });
  });

  it('respects direction and unknown stations', async () => {
    expect(await search('CCC', 'AAA', '2027-01-04')).toEqual([]);
    expect(await search('AAA', 'ZZZ', '2027-01-04')).toEqual([]);
  });

  it('marks results bookable only inside the booking window', async () => {
    const [r] = await search('AAA', 'CCC', '2027-01-04');
    // Today (2026-12) is after booking opens (2026-09) and before departure.
    expect(r!.bookable).toBe(true);
    await sql`UPDATE train_runs SET booking_opens_at = now() + interval '1 day' WHERE id = ${runId}`.execute(
      t.db,
    );
    const [later] = await search('AAA', 'CCC', '2027-01-04');
    expect(later!.bookable).toBe(false);
    await sql`UPDATE train_runs SET booking_opens_at = departs_at - interval '120 days' WHERE id = ${runId}`.execute(
      t.db,
    );
  });

  it('validates the query', async () => {
    const res = await t.app.inject({
      method: 'GET',
      url: '/v1/search?from=AAA&to=CCC&date=tomorrow',
    });
    expect(res.statusCode).toBe(400);
  });

  it('resolves a journey for booking with fare, segment and boarding time', async () => {
    const journey = await resolveJourney(t.db, {
      trainRunId: runId,
      fromStation: 'BBB',
      toStation: 'CCC',
      travelClass: 'SL',
    });
    expect(journey).toEqual({
      trainRunId: runId,
      trainNumber: '12951',
      fromStopSeq: 2,
      toStopSeq: 3,
      boardingAt: new Date('2027-01-04T19:40:00.000Z'),
      distanceKm: 300,
      fareMinor: 2000 + 50 * 300,
      bookable: true,
    });
  });

  it.each([
    [
      'wrong direction',
      { fromStation: 'CCC', toStation: 'AAA', travelClass: '3A' },
      'JOURNEY_NOT_FOUND',
    ],
    [
      'class not on train',
      { fromStation: 'AAA', toStation: 'CCC', travelClass: '1A' },
      'CLASS_NOT_OFFERED',
    ],
  ] as const)('refuses to resolve: %s', async (_n, input, code) => {
    await expect(resolveJourney(t.db, { trainRunId: runId, ...input })).rejects.toMatchObject({
      code,
    });
  });
});

describe('search availability', () => {
  it('reflects holds on the searched segment only', async () => {
    const { holdSeats } = await import('../../src/modules/inventory/index.js');
    const { withTransaction } = await import('../../src/platform/tx.js');
    const t = await createTestApp();
    try {
      const admin = await signUp(t.app, t.db, { admin: true });
      await seedOvernightTrain(t.app, admin);
      const [run] = await scheduleRuns(t.app, admin, '12951', '2027-01-04', '2027-01-04');
      const { stubBooking } = await import('../helpers/inventory-fixtures.js');
      const bookingId = crypto.randomUUID();
      const pax = [crypto.randomUUID(), crypto.randomUUID()];
      await stubBooking(t.db, { bookingId, trainRunId: run!.trainRunId, passengerIds: pax });
      await withTransaction(t.db, (tx) =>
        holdSeats(tx, {
          trainRunId: run!.trainRunId,
          travelClass: 'SL',
          fromStopSeq: 1,
          toStopSeq: 2, // AAA → BBB only
          bookingId,
          passengers: pax.map((passengerId) => ({ passengerId })),
          holdTtlSeconds: 600,
        }),
      );
      const get = async (from: string, to: string, date: string) =>
        (
          await t.app.inject({
            method: 'GET',
            url: `/v1/search?from=${from}&to=${to}&date=${date}`,
          })
        )
          .json<SearchResponse>()
          .results[0]!.classes.find((c) => c.travelClass === 'SL')!.available;
      expect(await get('AAA', 'CCC', '2027-01-04')).toBe(70);
      expect(await get('BBB', 'CCC', '2027-01-05')).toBe(72);
    } finally {
      await t.close();
    }
  });
});
