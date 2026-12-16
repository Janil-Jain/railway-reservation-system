import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expireHeldBookings } from '../../src/modules/booking/index.js';
import { processWebhookInbox, settlePayment } from '../../src/modules/payments/index.js';
import { createDb, type Db } from '../../src/platform/db.js';
import { signUp, type TestUser } from '../helpers/auth.js';
import { bookingRequest, createHeldBooking } from '../helpers/booking-fixtures.js';
import { tinyRun } from '../helpers/inventory-fixtures.js';
import {
  deliver,
  expireHold,
  moneyKeptWithoutBooking,
  paymentsDeps,
  startPayment,
} from '../helpers/payment-fixtures.js';
import { createTestApp } from '../helpers/test-app.js';

describe('payment settlement races (booking-invariants.md §10)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let wide: Db;
  let user: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    wide = createDb(t.dbUrl, { maxConnections: 30, onIdleConnectionError: () => {} });
    user = await signUp(t.app, t.db);
  });
  afterAll(async () => {
    await wide.destroy();
    await t.close();
  });

  const outcome = async (bookingId: string, intentId: string) => {
    const { rows } = await sql<{
      status: string;
      applied: boolean;
      refunds: number;
      active: number;
    }>`
      SELECT b.status, i.applied,
             (SELECT count(*)::int FROM refunds r WHERE r.payment_intent_id = i.id) AS refunds,
             (SELECT count(*)::int FROM seat_allocations a
              WHERE a.booking_id = b.id AND a.status IN ('HELD', 'CONFIRMED')) AS active
      FROM bookings b JOIN payment_intents i ON i.booking_id = b.id
      WHERE b.id = ${bookingId} AND i.id = ${intentId}`.execute(t.db);
    return rows[0]!;
  };

  it('payment success racing the hold-expiry sweeper ends confirmed or refunded, never both or neither', async () => {
    for (let i = 0; i < 8; i++) {
      const run = await tinyRun(t, 1);
      const b = await createHeldBooking(t.app, user, bookingRequest(run));
      const p = await startPayment(t, user, b.id);
      await expireHold(t.db, b.id);
      // Half the time a rival grabs the seat, so the late-payment path must refund.
      if (i % 2 === 1)
        await createHeldBooking(t.app, await signUp(t.app, t.db), bookingRequest(run));
      const hook = await t.provider.completePayment(p.id, 'SUCCEEDED');
      await deliver(t, hook);

      await Promise.all([expireHeldBookings(wide), processWebhookInbox(paymentsDeps(t, wide))]);
      await processWebhookInbox(paymentsDeps(t, wide)); // drain if the race skipped it

      const o = await outcome(b.id, p.id);
      if (o.applied) {
        expect(o).toMatchObject({ status: 'CONFIRMED', refunds: 0, active: 1 });
      } else {
        expect(o.refunds).toBe(1);
        expect(o.status).not.toBe('CONFIRMED');
        expect(o.active).toBe(0);
      }
    }
    expect(await moneyKeptWithoutBooking(t.db)).toEqual([]);
  });

  it('concurrent settlement of the same success confirms once', async () => {
    const run = await tinyRun(t, 2);
    const b = await createHeldBooking(t.app, user, bookingRequest(run));
    const p = await startPayment(t, user, b.id);
    await t.provider.completePayment(p.id, 'SUCCEEDED');
    const result = {
      intentId: p.id,
      outcome: 'SUCCEEDED' as const,
      providerRef: `fakepay_${p.id}`,
      amountMinor: b.totalMinor,
      currency: 'INR',
    };
    const outcomes = await Promise.all(
      Array.from({ length: 6 }, () => settlePayment(paymentsDeps(t, wide), result)),
    );
    expect(outcomes.filter((o) => o === 'CONFIRMED')).toHaveLength(1);
    expect(outcomes.filter((o) => o === 'ALREADY_SETTLED')).toHaveLength(5);
    const { rows } = await sql<{ n: number }>`SELECT count(*)::int AS n FROM booking_events
      WHERE booking_id = ${b.id} AND to_status = 'CONFIRMED'`.execute(t.db);
    expect(rows[0]!.n).toBe(1);
  });

  it('late payments for many expired bookings competing for few seats: confirmed + refunded = paid', async () => {
    const run = await tinyRun(t, 2);
    const paid: { bookingId: string; intentId: string; amountMinor: number }[] = [];
    for (let i = 0; i < 6; i++) {
      const u = await signUp(t.app, t.db);
      // Each booking holds a seat and then expires, freeing it for the next booking.
      const b = await createHeldBooking(t.app, u, bookingRequest(run));
      const p = await startPayment(t, u, b.id);
      await expireHold(t.db, b.id);
      await expireHeldBookings(t.db);
      await t.provider.completePayment(p.id, 'SUCCEEDED');
      paid.push({ bookingId: b.id, intentId: p.id, amountMinor: b.totalMinor });
    }
    const outcomes = await Promise.all(
      paid.map((x) =>
        settlePayment(paymentsDeps(t, wide), {
          intentId: x.intentId,
          outcome: 'SUCCEEDED',
          providerRef: `fakepay_${x.intentId}`,
          amountMinor: x.amountMinor,
          currency: 'INR',
        }),
      ),
    );
    expect(outcomes.filter((o) => o === 'CONFIRMED')).toHaveLength(2); // two seats
    expect(outcomes.filter((o) => o === 'REFUNDED')).toHaveLength(4);
    const { rows } = await sql<{ seats: number }>`
      SELECT count(DISTINCT a.run_seat_id)::int AS seats FROM seat_allocations a
      WHERE a.train_run_id = ${run} AND a.status = 'CONFIRMED'`.execute(t.db);
    expect(rows[0]!.seats).toBe(2);
    expect(await moneyKeptWithoutBooking(t.db)).toEqual([]);
  });
});
