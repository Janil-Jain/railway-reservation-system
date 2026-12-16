import { randomUUID } from 'node:crypto';
import type { CancellationResponse, SearchResponse } from '@railway/shared';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { executeDueRefunds } from '../../src/modules/payments/index.js';
import { signUp, type TestUser } from '../helpers/auth.js';
import { bookingRequest, createHeldBooking, passenger } from '../helpers/booking-fixtures.js';
import { scheduleRuns, seedOvernightTrain } from '../helpers/catalog-fixtures.js';
import {
  confirmedBooking,
  moneyKeptWithoutBooking,
  paymentsDeps,
} from '../helpers/payment-fixtures.js';
import { createTestApp } from '../helpers/test-app.js';

const FARE_3A = 5000 + 150 * 500; // AAA → CCC
const FLAT_3A = 18_000;

describe('cancellation and refunds', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let user: TestUser;
  let runId: number;

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await signUp(t.app, t.db, { admin: true });
    await seedOvernightTrain(t.app, admin);
    runId = (await scheduleRuns(t.app, admin, '12951', '2027-01-04', '2027-01-04'))[0]!.trainRunId;
    user = await signUp(t.app, t.db);
  });
  afterEach(async () => {
    expect(await moneyKeptWithoutBooking(t.db)).toEqual([]); // I4
  });
  afterAll(() => t.close());

  const cancel = (
    u: TestUser,
    bookingId: string,
    passengerIds: string[],
    key: string = randomUUID(),
  ) =>
    t.app.inject({
      method: 'POST',
      url: `/v1/bookings/${bookingId}/cancellations`,
      payload: { passengerIds },
      headers: { cookie: u.cookie, 'idempotency-key': key },
    });
  const threePassengers = () =>
    confirmedBooking(
      t,
      user,
      bookingRequest(runId, { passengers: [passenger(1), passenger(2), passenger(3)] }),
    );
  const free3A = async () =>
    (await t.app.inject({ method: 'GET', url: '/v1/search?from=AAA&to=CCC&date=2027-01-04' }))
      .json<SearchResponse>()
      .results[0]!.classes.find((c) => c.travelClass === '3A')!.available;
  const refundRows = async (bookingId: string) =>
    (
      await sql<{ amountMinor: number; reason: string; status: string }>`
        SELECT amount_minor AS "amountMinor", reason, status FROM refunds
        WHERE booking_id = ${bookingId} ORDER BY created_at`.execute(t.db)
    ).rows;
  /** Moves the booking's boarding time to `hours` from now (DB clock). */
  const boardIn = (bookingId: string, hours: number) =>
    sql`UPDATE bookings SET boarding_at = now() + make_interval(mins => ${Math.round(hours * 60)})
        WHERE id = ${bookingId}`.execute(t.db);

  it('cancels one passenger: seat freed at once, policy refund recorded, booking partially cancelled', async () => {
    const { booking } = await threePassengers();
    const before = await free3A();
    const [p1] = booking.passengers;

    const res = await cancel(user, booking.id, [p1!.id]);
    expect(res.statusCode).toBe(200);
    const body = res.json<CancellationResponse>();
    expect(body.cancellation).toEqual({
      passengerIds: [p1!.id],
      refundMinor: FARE_3A - FLAT_3A, // departure is weeks away: flat charge
      deductionMinor: FLAT_3A,
    });
    expect(body.booking.status).toBe('PARTIALLY_CANCELLED');
    const cancelled = body.booking.passengers.find((p) => p.id === p1!.id)!;
    expect(cancelled).toMatchObject({
      status: 'CANCELLED',
      refundMinor: FARE_3A - FLAT_3A,
      seat: null,
    });
    expect(body.booking.passengers.filter((p) => p.status === 'ACTIVE')).toHaveLength(2);
    expect(body.booking.refunds).toEqual([
      {
        id: expect.any(String),
        amountMinor: FARE_3A - FLAT_3A,
        reason: 'PASSENGER_CANCELLED',
        status: 'PENDING',
      },
    ]);
    expect(await free3A()).toBe(before + 1);

    const events = await sql<{ eventType: string; payload: { passengerIds: string[] } }>`
      SELECT event_type AS "eventType", payload FROM outbox_events
      WHERE aggregate_id = ${booking.id} AND event_type = 'BookingPartiallyCancelled'`.execute(
      t.db,
    );
    expect(events.rows[0]!.payload.passengerIds).toEqual([p1!.id]);
  });

  it('cancels the remaining passengers: booking CANCELLED, refunds never exceed what was paid', async () => {
    const { booking, payment } = await threePassengers();
    const [p1, p2, p3] = booking.passengers;
    await cancel(user, booking.id, [p1!.id]);
    const res = await cancel(user, booking.id, [p2!.id, p3!.id]);
    expect(res.json<CancellationResponse>().booking.status).toBe('CANCELLED');

    const rows = await refundRows(booking.id);
    expect(rows.map((r) => r.amountMinor)).toEqual([FARE_3A - FLAT_3A, 2 * (FARE_3A - FLAT_3A)]);
    const total = rows.reduce((s, r) => s + r.amountMinor, 0);
    expect(total).toBeLessThanOrEqual(payment.amountMinor);

    await executeDueRefunds(paymentsDeps(t)); // processes every due refund, including earlier tests'
    expect((await refundRows(booking.id)).map((r) => r.status)).toEqual(['SUCCEEDED', 'SUCCEEDED']);
    const { rows: alloc } = await sql<{ n: number }>`SELECT count(*)::int AS n FROM seat_allocations
      WHERE booking_id = ${booking.id} AND status IN ('HELD', 'CONFIRMED')`.execute(t.db);
    expect(alloc[0]!.n).toBe(0);
  });

  it('is idempotent per key and refuses to cancel a passenger twice', async () => {
    const { booking } = await threePassengers();
    const id = booking.passengers[0]!.id;
    const key = randomUUID();
    const first = await cancel(user, booking.id, [id], key);
    const replay = await cancel(user, booking.id, [id], key);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.json()).toEqual(first.json());

    const again = await cancel(user, booking.id, [id]);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: 'PASSENGER_NOT_ACTIVE', passengerIds: [id] });
    expect(await refundRows(booking.id)).toHaveLength(1);
  });

  it.each([
    [72, FARE_3A - FLAT_3A],
    [24, FARE_3A - Math.ceil(FARE_3A / 4)],
    [6, FARE_3A - Math.ceil(FARE_3A / 2)],
  ])('applies the policy by time to departure (%s h → refund %s)', async (hours, refund) => {
    const { booking } = await threePassengers();
    await boardIn(booking.id, hours);
    const res = await cancel(user, booking.id, [booking.passengers[0]!.id]);
    expect(res.json<CancellationResponse>().cancellation.refundMinor).toBe(refund);
  });

  it('releases the seat but refunds nothing within 4 hours of departure', async () => {
    const { booking } = await threePassengers();
    await boardIn(booking.id, 2);
    const res = await cancel(user, booking.id, [booking.passengers[0]!.id]);
    expect(res.json<CancellationResponse>().cancellation).toMatchObject({
      refundMinor: 0,
      deductionMinor: FARE_3A,
    });
    expect(await refundRows(booking.id)).toEqual([]);
  });

  it('refuses after departure, for other people’s bookings, unknown passengers and unpaid bookings', async () => {
    const { booking } = await threePassengers();
    const pid = booking.passengers[0]!.id;

    const stranger = await signUp(t.app, t.db);
    expect((await cancel(stranger, booking.id, [pid])).statusCode).toBe(404);

    const unknown = await cancel(user, booking.id, [randomUUID()]);
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json()).toMatchObject({ code: 'UNKNOWN_PASSENGER' });

    await boardIn(booking.id, -1);
    const departed = await cancel(user, booking.id, [pid]);
    expect(departed.statusCode).toBe(409);
    expect(departed.json()).toMatchObject({ code: 'ALREADY_DEPARTED' });

    const held = await createHeldBooking(t.app, user, bookingRequest(runId));
    const unpaid = await cancel(user, held.id, [held.passengers[0]!.id]);
    expect(unpaid.statusCode).toBe(409);
    expect(unpaid.json()).toMatchObject({ code: 'BOOKING_NOT_CANCELLABLE', bookingStatus: 'HELD' });
  });

  it('serializes concurrent cancellations: different passengers both succeed, the same one only once', async () => {
    const { booking, payment } = await threePassengers();
    const [p1, p2, p3] = booking.passengers;
    const [a, b] = await Promise.all([
      cancel(user, booking.id, [p1!.id]),
      cancel(user, booking.id, [p2!.id]),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);

    const same = await Promise.all([
      cancel(user, booking.id, [p3!.id]),
      cancel(user, booking.id, [p3!.id]),
    ]);
    expect(same.map((r) => r.statusCode).sort()).toEqual([200, 409]);

    const { rows } = await sql<{ status: string; transitions: number }>`
      SELECT b.status, (SELECT count(*)::int FROM booking_events e
                        WHERE e.booking_id = b.id AND e.to_status = 'CANCELLED') AS transitions
      FROM bookings b WHERE b.id = ${booking.id}`.execute(t.db);
    expect(rows[0]).toEqual({ status: 'CANCELLED', transitions: 1 });
    const total = (await refundRows(booking.id)).reduce((s, r) => s + r.amountMinor, 0);
    expect(total).toBe(3 * (FARE_3A - FLAT_3A));
    expect(total).toBeLessThanOrEqual(payment.amountMinor);
  });

  it('lets a cancelled seat be booked again by someone else', async () => {
    const { booking } = await threePassengers();
    await cancel(
      user,
      booking.id,
      booking.passengers.map((p) => p.id),
    );
    const other = await signUp(t.app, t.db);
    const again = await createHeldBooking(t.app, other, bookingRequest(runId));
    expect(again.status).toBe('HELD');
  });
});
