import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expireHeldBookings } from '../../src/modules/booking/index.js';
import { createDb, type Db } from '../../src/platform/db.js';
import { signUp, type TestUser } from '../helpers/auth.js';
import { bookingRequest, createHeldBooking } from '../helpers/booking-fixtures.js';
import { tinyRun } from '../helpers/inventory-fixtures.js';
import { createTestApp } from '../helpers/test-app.js';

describe('hold expiry sweeper', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let wide: Db;
  let user: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    wide = createDb(t.dbUrl, { maxConnections: 20, onIdleConnectionError: () => {} });
    user = await signUp(t.app, t.db);
  });
  afterAll(async () => {
    await wide.destroy();
    await t.close();
  });

  /** Moves a booking's hold into the past (both the booking and its allocations). */
  const age = (bookingId: string) =>
    sql`WITH b AS (UPDATE bookings SET hold_expires_at = now() - interval '1 second'
                   WHERE id = ${bookingId} RETURNING id)
        UPDATE seat_allocations SET expires_at = now() - interval '1 second'
        WHERE booking_id IN (SELECT id FROM b)`.execute(t.db);

  const state = async (bookingId: string) => {
    const { rows } = await sql<{ status: string; allocations: string[]; events: number }>`
      SELECT b.status,
             (SELECT array_agg(a.status || ':' || coalesce(a.released_reason, '') ORDER BY a.id)
              FROM seat_allocations a WHERE a.booking_id = b.id) AS allocations,
             (SELECT count(*)::int FROM booking_events e WHERE e.booking_id = b.id) AS events
      FROM bookings b WHERE b.id = ${bookingId}`.execute(t.db);
    return rows[0]!;
  };

  it('expires overdue holds, releases their seats, and emits BookingExpired', async () => {
    const run = await tinyRun(t, 2);
    const b = await createHeldBooking(t.app, user, bookingRequest(run));
    await age(b.id);

    expect(await expireHeldBookings(t.db)).toBe(1);
    expect(await state(b.id)).toEqual({
      status: 'EXPIRED',
      allocations: ['RELEASED:HOLD_EXPIRED'],
      events: 2,
    });
    const { rows } = await sql<{ eventType: string }>`SELECT event_type AS "eventType"
      FROM outbox_events WHERE aggregate_id = ${b.id} ORDER BY id`.execute(t.db);
    expect(rows.map((r) => r.eventType)).toEqual(['BookingHeld', 'BookingExpired']);
    expect(await expireHeldBookings(t.db)).toBe(0); // idempotent
  });

  it('leaves holds that have not expired alone', async () => {
    const run = await tinyRun(t, 1);
    const b = await createHeldBooking(t.app, user, bookingRequest(run));
    await expireHeldBookings(t.db);
    expect((await state(b.id)).status).toBe('HELD');
  });

  it('handles a booking whose seats were already lazily released by another allocator', async () => {
    const run = await tinyRun(t, 1);
    const b = await createHeldBooking(t.app, user, bookingRequest(run));
    await age(b.id);
    const other = await signUp(t.app, t.db);
    await createHeldBooking(t.app, other, bookingRequest(run)); // takes the seat, releasing b's hold
    expect(await expireHeldBookings(t.db)).toBe(1);
    expect(await state(b.id)).toEqual({
      status: 'EXPIRED',
      allocations: ['RELEASED:HOLD_EXPIRED'],
      events: 2,
    });
  });

  it('processes each overdue booking exactly once with several sweepers running at once', async () => {
    const run = await tinyRun(t, 12);
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const b = await createHeldBooking(t.app, user, bookingRequest(run));
      await age(b.id);
      ids.push(b.id);
    }
    const counts = await Promise.all(Array.from({ length: 4 }, () => expireHeldBookings(wide, 3)));
    let total = counts.reduce((a, b) => a + b, 0);
    total += await expireHeldBookings(t.db); // drain anything skipped while locked
    expect(total).toBe(12);
    for (const id of ids) expect(await state(id)).toMatchObject({ status: 'EXPIRED', events: 2 });
  });

  it('stays consistent when sweepers and new bookings release the same expired holds concurrently', async () => {
    const run = await tinyRun(t, 8);
    for (let i = 0; i < 6; i++) {
      const b = await createHeldBooking(
        t.app,
        user,
        bookingRequest(run, { passengers: [{ fullName: 'A', age: 30, gender: 'F' }] }),
      );
      await age(b.id);
    }
    const buyers = await Promise.all(Array.from({ length: 6 }, () => signUp(t.app, t.db)));
    const results = await Promise.allSettled([
      expireHeldBookings(wide),
      expireHeldBookings(wide),
      ...buyers.map((u) =>
        t.app.inject({
          method: 'POST',
          url: '/v1/bookings',
          payload: bookingRequest(run),
          headers: { cookie: u.cookie, 'idempotency-key': randomUUID() },
        }),
      ),
    ]);
    for (const r of results) expect(r.status).toBe('fulfilled');
    for (const r of results.slice(2)) {
      if (r.status === 'fulfilled')
        expect((r.value as { statusCode: number }).statusCode).toBe(201);
    }
    await expireHeldBookings(t.db);
    const { rows } = await sql<{ status: string; n: number }>`
      SELECT status, count(*)::int AS n FROM bookings WHERE train_run_id = ${run}
      GROUP BY status ORDER BY status`.execute(t.db);
    expect(rows).toEqual([
      { status: 'EXPIRED', n: 6 },
      { status: 'HELD', n: 6 },
    ]);
  });

  it('abandon racing the sweeper ends in exactly one terminal state with one transition', async () => {
    for (let i = 0; i < 5; i++) {
      const run = await tinyRun(t, 1);
      const b = await createHeldBooking(t.app, user, bookingRequest(run));
      await age(b.id);
      const [, abandoned] = await Promise.all([
        expireHeldBookings(wide),
        t.app.inject({
          method: 'POST',
          url: `/v1/bookings/${b.id}/abandon`,
          headers: { cookie: user.cookie, 'idempotency-key': randomUUID() },
        }),
      ]);
      const s = await state(b.id);
      expect(['EXPIRED', 'ABANDONED']).toContain(s.status);
      expect(s.events).toBe(2);
      expect(s.allocations).toHaveLength(1);
      expect(s.allocations[0]).toMatch(/^RELEASED:/);
      expect(abandoned.statusCode).toBe(s.status === 'ABANDONED' ? 200 : 409);
    }
  });
});

describe('booking table invariants', () => {
  it('allows a hold expiry only on HELD bookings', async () => {
    const t = await createTestApp();
    try {
      const user = await signUp(t.app, t.db);
      const run = await tinyRun(t, 1);
      const b = await createHeldBooking(t.app, user, bookingRequest(run));
      const err = await sql`UPDATE bookings SET status = 'EXPIRED' WHERE id = ${b.id}`
        .execute(t.db)
        .catch((e: unknown) => e);
      expect(err).toMatchObject({ code: '23514' }); // check_violation: EXPIRED with an expiry
    } finally {
      await t.close();
    }
  });
});
