import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { BookingListResponse, BookingResponse, SearchResponse } from '@railway/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signUp, type TestUser } from '../helpers/auth.js';
import {
  bookingRequest,
  createHeldBooking,
  passenger,
  postBooking,
} from '../helpers/booking-fixtures.js';
import { tinyRun } from '../helpers/inventory-fixtures.js';
import { scheduleRuns, seedOvernightTrain } from '../helpers/catalog-fixtures.js';
import { createTestApp } from '../helpers/test-app.js';

describe('booking: create, view, abandon', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let user: TestUser;
  let runId: number;

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await signUp(t.app, t.db, { admin: true });
    await seedOvernightTrain(t.app, admin);
    const runs = await scheduleRuns(t.app, admin, '12951', '2027-01-04', '2027-01-04');
    runId = runs[0]!.trainRunId;
    user = await signUp(t.app, t.db);
  });
  afterAll(() => t.close());

  const get = (u: TestUser, url: string) =>
    t.app.inject({ method: 'GET', url, headers: { cookie: u.cookie } });
  const abandon = (u: TestUser, id: string, key: string = randomUUID()) =>
    t.app.inject({
      method: 'POST',
      url: `/v1/bookings/${id}/abandon`,
      headers: { cookie: u.cookie, 'idempotency-key': key },
    });
  const freeSeats = async (cls: '3A' | 'SL', from = 'AAA', to = 'CCC', date = '2027-01-04') =>
    (await t.app.inject({ method: 'GET', url: `/v1/search?from=${from}&to=${to}&date=${date}` }))
      .json<SearchResponse>()
      .results.find((r) => r.trainRunId === runId)!
      .classes.find((c) => c.travelClass === cls)!.available;

  it('holds seats and creates a HELD booking with a PNR, fare snapshot and seats in one coach', async () => {
    const before = await freeSeats('3A');
    const res = await postBooking(
      t.app,
      user,
      bookingRequest(runId, { passengers: [passenger(1), passenger(2), passenger(3)] }),
    );
    expect(res.statusCode).toBe(201);
    const b = res.json<BookingResponse>().booking;

    expect(b).toMatchObject({
      status: 'HELD',
      trainRunId: runId,
      trainNumber: '12951',
      from: 'AAA',
      to: 'CCC',
      boardingAt: '2027-01-04T16:30:00.000Z',
      travelClass: '3A',
      totalMinor: 3 * (5000 + 150 * 500),
      currency: 'INR',
      version: 0,
    });
    expect(b.pnr).toMatch(/^[1-9][0-9]{9}$/);
    expect(b.passengers).toHaveLength(3);
    for (const p of b.passengers) {
      expect(p).toMatchObject({ status: 'ACTIVE', fareMinor: 5000 + 150 * 500 });
      expect(p.seat).toMatchObject({ coachCode: 'B1' });
    }
    expect(res.headers.etag).toBe('"0"');
    expect(await freeSeats('3A')).toBe(before - 3);

    // Booking and its seat holds expire at exactly the same instant (one transaction, one now()).
    const { rows } = await sql<{ same: boolean; minutes: number }>`
      SELECT bool_and(a.expires_at = b.hold_expires_at) AS same,
             round(extract(epoch FROM b.hold_expires_at - b.created_at) / 60)::int AS minutes
      FROM bookings b JOIN seat_allocations a ON a.booking_id = b.id
      WHERE b.id = ${b.id} GROUP BY b.hold_expires_at, b.created_at`.execute(t.db);
    expect(rows[0]).toEqual({ same: true, minutes: 10 });

    // Audit trail and outbox event in the same transaction.
    const events = await sql<{ fromStatus: string | null; toStatus: string; actor: string }>`
      SELECT from_status AS "fromStatus", to_status AS "toStatus", actor
      FROM booking_events WHERE booking_id = ${b.id}`.execute(t.db);
    expect(events.rows).toEqual([
      { fromStatus: null, toStatus: 'HELD', actor: expect.stringMatching(/^user:/) },
    ]);
    const outbox = await sql<{ eventType: string }>`
      SELECT event_type AS "eventType" FROM outbox_events WHERE aggregate_id = ${b.id}`.execute(
      t.db,
    );
    expect(outbox.rows).toEqual([{ eventType: 'BookingHeld' }]);
  });

  it('requires sign-in and an idempotency key, and replays retries without a second booking', async () => {
    const anon = await t.app.inject({
      method: 'POST',
      url: '/v1/bookings',
      payload: bookingRequest(runId),
    });
    expect(anon.statusCode).toBe(401);

    const noKey = await t.app.inject({
      method: 'POST',
      url: '/v1/bookings',
      payload: bookingRequest(runId),
      headers: { cookie: user.cookie },
    });
    expect(noKey.statusCode).toBe(400);

    const key = randomUUID();
    const first = await postBooking(t.app, user, bookingRequest(runId), key);
    const retry = await postBooking(t.app, user, bookingRequest(runId), key);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(retry.json<BookingResponse>().booking.id).toBe(first.json<BookingResponse>().booking.id);
    const { rows } = await sql<{ n: number }>`SELECT count(*)::int AS n FROM bookings
      WHERE id = ${first.json<BookingResponse>().booking.id}`.execute(t.db);
    expect(rows[0]!.n).toBe(1);
  });

  it.each([
    ['no passengers', { passengers: [] }],
    ['seven passengers', { passengers: Array.from({ length: 7 }, (_, i) => passenger(i)) }],
    ['age out of range', { passengers: [{ ...passenger(1), age: 130 }] }],
  ])('validates the request: %s', async (_n, over) => {
    const res = await postBooking(t.app, user, bookingRequest(runId, over));
    expect(res.statusCode).toBe(400);
  });

  it.each([
    ['wrong direction', { from: 'CCC', to: 'AAA' }, 404, 'JOURNEY_NOT_FOUND'],
    ['class not offered', { travelClass: '1A' as const }, 400, 'CLASS_NOT_OFFERED'],
    ['unknown run', { trainRunId: 999_999 }, 404, 'JOURNEY_NOT_FOUND'],
  ])('rejects journeys that cannot be booked: %s', async (_n, over, status, code) => {
    const res = await postBooking(t.app, user, bookingRequest(runId, over));
    expect(res.statusCode).toBe(status);
    expect(res.json()).toMatchObject({ code });
  });

  it('refuses runs whose booking window is not open', async () => {
    await sql`UPDATE train_runs SET booking_opens_at = now() + interval '1 day' WHERE id = ${runId}`.execute(
      t.db,
    );
    try {
      const res = await postBooking(t.app, user, bookingRequest(runId));
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ code: 'BOOKING_CLOSED' });
    } finally {
      await sql`UPDATE train_runs SET booking_opens_at = departs_at - interval '120 days' WHERE id = ${runId}`.execute(
        t.db,
      );
    }
  });

  it('rolls everything back when seats run out, and lets the client retry the same key', async () => {
    const tiny = await tinyRun(t, 1);
    const holder = await signUp(t.app, t.db);
    await createHeldBooking(t.app, holder, bookingRequest(tiny));

    const key = randomUUID();
    const res = await postBooking(t.app, user, bookingRequest(tiny), key);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'SEATS_UNAVAILABLE', available: 0 });
    const { rows } = await sql<{ n: number }>`SELECT count(*)::int AS n FROM bookings
      WHERE train_run_id = ${tiny}`.execute(t.db);
    expect(rows[0]!.n).toBe(1); // only the holder's booking exists

    const retry = await postBooking(t.app, user, bookingRequest(tiny), key);
    expect(retry.headers['idempotent-replayed']).not.toBe('true'); // re-executed, not replayed
  });

  it('shows a booking to its owner and admins only', async () => {
    const b = await createHeldBooking(t.app, user, bookingRequest(runId));
    const mine = await get(user, `/v1/bookings/${b.pnr}`);
    expect(mine.statusCode).toBe(200);
    expect(mine.json<BookingResponse>().booking.id).toBe(b.id);

    const stranger = await signUp(t.app, t.db);
    expect((await get(stranger, `/v1/bookings/${b.pnr}`)).statusCode).toBe(404);
    const admin = await signUp(t.app, t.db, { admin: true });
    expect((await get(admin, `/v1/bookings/${b.pnr}`)).statusCode).toBe(200);
    expect((await get(user, '/v1/bookings/not-a-pnr')).statusCode).toBe(400);
  });

  it('lists the signed-in user’s bookings, newest first', async () => {
    const u = await signUp(t.app, t.db);
    const a = await createHeldBooking(t.app, u, bookingRequest(runId));
    const b = await createHeldBooking(t.app, u, bookingRequest(runId, { travelClass: 'SL' }));
    const res = await get(u, '/v1/me/bookings');
    expect(res.json<BookingListResponse>().bookings.map((x) => x.id)).toEqual([b.id, a.id]);
  });

  it('abandons a held booking, frees its seats at once, and records the transition', async () => {
    const before = await freeSeats('SL');
    const b = await createHeldBooking(t.app, user, bookingRequest(runId, { travelClass: 'SL' }));
    expect(await freeSeats('SL')).toBe(before - 1);

    const key = randomUUID();
    const res = await abandon(user, b.id, key);
    expect(res.statusCode).toBe(200);
    const after = res.json<BookingResponse>().booking;
    expect(after).toMatchObject({ status: 'ABANDONED', version: 1, holdExpiresAt: null });
    expect(after.passengers[0]!.seat).toBeNull();
    expect(await freeSeats('SL')).toBe(before);

    expect((await abandon(user, b.id, key)).headers['idempotent-replayed']).toBe('true');
    const again = await abandon(user, b.id);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
      bookingStatus: 'ABANDONED',
    });

    const outbox = await sql<{
      eventType: string;
    }>`SELECT event_type AS "eventType" FROM outbox_events
      WHERE aggregate_id = ${b.id} ORDER BY id`.execute(t.db);
    expect(outbox.rows.map((r) => r.eventType)).toEqual(['BookingHeld', 'BookingAbandoned']);
  });

  it('does not let another user abandon your booking', async () => {
    const b = await createHeldBooking(t.app, user, bookingRequest(runId));
    const other = await signUp(t.app, t.db);
    expect((await abandon(other, b.id)).statusCode).toBe(404);
  });

  it('gives exactly K bookings to N concurrent customers competing for the last K seats', async () => {
    const tiny = await tinyRun(t, 3);
    const customers = await Promise.all(Array.from({ length: 15 }, () => signUp(t.app, t.db)));
    const results = await Promise.all(
      customers.map((c) => postBooking(t.app, c, bookingRequest(tiny))),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(3);
    expect(results.filter((r) => r.statusCode === 409)).toHaveLength(12);
    const { rows } = await sql<{ bookings: number; seats: number }>`
      SELECT count(DISTINCT b.id)::int AS bookings, count(DISTINCT a.run_seat_id)::int AS seats
      FROM bookings b JOIN seat_allocations a ON a.booking_id = b.id
      WHERE b.train_run_id = ${tiny}`.execute(t.db);
    expect(rows[0]).toEqual({ bookings: 3, seats: 3 });
  });
});
