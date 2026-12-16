import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signUp, type TestUser } from '../helpers/auth.js';
import {
  adminPost,
  overnightTrain,
  scheduleRuns,
  seedOvernightTrain,
} from '../helpers/catalog-fixtures.js';
import { createTestApp } from '../helpers/test-app.js';

describe('catalog administration', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await signUp(t.app, t.db, { admin: true });
    await seedOvernightTrain(t.app, admin);
  });
  afterAll(() => t.close());

  it('only lets admins change the catalog', async () => {
    const passenger = await signUp(t.app, t.db);
    const res = await adminPost(t.app, passenger, '/v1/admin/stations', { code: 'ZZZ', name: 'Z' });
    expect(res.statusCode).toBe(403);
    const anon = await t.app.inject({
      method: 'POST',
      url: '/v1/admin/stations',
      payload: { code: 'ZZZ', name: 'Z' },
    });
    expect(anon.statusCode).toBe(401);
  });

  it('requires an idempotency key and replays retries', async () => {
    const noKey = await t.app.inject({
      method: 'POST',
      url: '/v1/admin/stations',
      payload: { code: 'DDD', name: 'Delta' },
      headers: { cookie: admin.cookie },
    });
    expect(noKey.statusCode).toBe(400);

    const key = crypto.randomUUID();
    const first = await adminPost(
      t.app,
      admin,
      '/v1/admin/stations',
      { code: 'DDD', name: 'Delta' },
      key,
    );
    const retry = await adminPost(
      t.app,
      admin,
      '/v1/admin/stations',
      { code: 'DDD', name: 'Delta' },
      key,
    );
    expect(first.statusCode).toBe(201);
    expect(retry.statusCode).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBe('true');
  });

  it('rejects duplicate stations and trains with 409', async () => {
    const st = await adminPost(t.app, admin, '/v1/admin/stations', { code: 'AAA', name: 'Again' });
    expect(st.json()).toMatchObject({ status: 409, code: 'STATION_EXISTS' });
    const tr = await adminPost(t.app, admin, '/v1/admin/trains', overnightTrain());
    expect(tr.json()).toMatchObject({ status: 409, code: 'TRAIN_EXISTS' });
  });

  it('reports every definition problem at once', async () => {
    const bad = overnightTrain({ number: '22222' });
    bad.stops[1]!.departureOffsetMin = 100; // before its arrival
    bad.fares = [bad.fares[0]!]; // SL has no fare
    const res = await adminPost(t.app, admin, '/v1/admin/trains', bad);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      code: 'INVALID_TRAIN_DEFINITION',
      issues: expect.arrayContaining([
        expect.objectContaining({ path: 'stops[1]' }),
        expect.objectContaining({ path: 'fares' }),
      ]),
    });
  });

  it('rejects stops at unknown stations', async () => {
    const res = await adminPost(t.app, admin, '/v1/admin/trains', {
      ...overnightTrain({ number: '33333' }),
      stops: [
        { stationCode: 'AAA', arrivalOffsetMin: null, departureOffsetMin: 0, distanceKm: 0 },
        { stationCode: 'NOPE', arrivalOffsetMin: 60, departureOffsetMin: null, distanceKm: 50 },
      ],
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'UNKNOWN_STATION', stationCodes: ['NOPE'] });
  });

  it('schedules runs on operating days only, with departure in the origin time zone', async () => {
    await seedOvernightTrain(t.app, admin, overnightTrain({ number: '44444', runsOn: [1] }));
    // 2027-01-04 and 2027-01-11 are Mondays.
    const created = await scheduleRuns(t.app, admin, '44444', '2027-01-04', '2027-01-12');
    expect(created.map((r) => r.serviceDate)).toEqual(['2027-01-04', '2027-01-11']);

    const { rows } = await sql<{ departsAt: Date; opensAt: Date }>`
      SELECT departs_at AS "departsAt", booking_opens_at AS "opensAt"
      FROM train_runs WHERE id = ${created[0]!.trainRunId}`.execute(t.db);
    // 22:00 IST = 16:30 UTC; booking opens 120 days earlier.
    expect(rows[0]!.departsAt.toISOString()).toBe('2027-01-04T16:30:00.000Z');
    expect(rows[0]!.opensAt.toISOString()).toBe('2026-09-06T16:30:00.000Z');
  });

  it('provisions every berth of every coach for each run, exactly once', async () => {
    await seedOvernightTrain(t.app, admin, overnightTrain({ number: '55555' }));
    const [run] = await scheduleRuns(t.app, admin, '55555', '2027-02-01', '2027-02-01');
    const again = await scheduleRuns(t.app, admin, '55555', '2027-02-01', '2027-02-01');
    expect(again).toEqual([]); // already scheduled: nothing new

    const { rows } = await sql<{ travelClass: string; n: number }>`
      SELECT travel_class AS "travelClass", count(*)::int AS n FROM run_seats
      WHERE train_run_id = ${run!.trainRunId} GROUP BY travel_class ORDER BY travel_class`.execute(
      t.db,
    );
    expect(rows).toEqual([
      { travelClass: '3A', n: 64 },
      { travelClass: 'SL', n: 72 },
    ]);
  });

  it('never duplicates runs or seats when scheduling concurrently', async () => {
    await seedOvernightTrain(t.app, admin, overnightTrain({ number: '66666' }));
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        adminPost(t.app, admin, '/v1/admin/trains/66666/runs', {
          fromDate: '2027-03-01',
          toDate: '2027-03-07',
        }),
      ),
    );
    expect(results.every((r) => r.statusCode === 201)).toBe(true);
    const created = results.flatMap((r) => r.json<{ created: unknown[] }>().created);
    expect(created).toHaveLength(7);

    const { rows } = await sql<{ runs: number; seats: number }>`
      SELECT count(DISTINCT r.id)::int AS runs, count(s.id)::int AS seats
      FROM train_runs r JOIN trains t ON t.id = r.train_id
      LEFT JOIN run_seats s ON s.train_run_id = r.id
      WHERE t.number = '66666'`.execute(t.db);
    expect(rows[0]).toEqual({ runs: 7, seats: 7 * (64 + 72) });
  });

  it('returns 404 when scheduling an unknown train', async () => {
    const res = await adminPost(t.app, admin, '/v1/admin/trains/99999/runs', {
      fromDate: '2027-01-01',
      toDate: '2027-01-02',
    });
    expect(res.statusCode).toBe(404);
  });
});
