import { randomUUID } from 'node:crypto';
import type { BookingResponse, PaymentResponse } from '@railway/shared';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { expireHeldBookings } from '../../src/modules/booking/index.js';
import {
  createRefund,
  executeDueRefunds,
  MAX_REFUND_ATTEMPTS,
  processWebhookInbox,
  reconcilePayments,
} from '../../src/modules/payments/index.js';
import { createDb } from '../../src/platform/db.js';
import { withTransaction } from '../../src/platform/tx.js';
import { signUp, type TestUser } from '../helpers/auth.js';
import { bookingRequest, createHeldBooking } from '../helpers/booking-fixtures.js';
import { tinyRun } from '../helpers/inventory-fixtures.js';
import {
  deliver,
  expireHold,
  moneyKeptWithoutBooking,
  paymentsDeps,
  postPayment,
  startPayment,
} from '../helpers/payment-fixtures.js';
import { createTestApp } from '../helpers/test-app.js';

describe('payments: initiation, webhooks, settlement, reconciliation, refunds', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let user: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    user = await signUp(t.app, t.db);
  });
  afterEach(async () => {
    expect(await moneyKeptWithoutBooking(t.db)).toEqual([]); // I4 after every scenario
  });
  afterAll(() => t.close());

  const deps = () => paymentsDeps(t);
  const heldBooking = async (seats = 2) =>
    createHeldBooking(t.app, user, bookingRequest(await tinyRun(t, seats)));
  const booking = async (id: string) =>
    (
      await sql<{
        status: string;
        pnr: string;
      }>`SELECT status, pnr FROM bookings WHERE id = ${id}`.execute(t.db)
    ).rows[0]!;
  const intent = async (id: string) =>
    (
      await sql<{ status: string; applied: boolean; needsReview: boolean }>`
        SELECT status, applied, needs_review AS "needsReview" FROM payment_intents WHERE id = ${id}`.execute(
        t.db,
      )
    ).rows[0]!;
  const refunds = async (bookingId: string) =>
    (
      await sql<{ reason: string; status: string; amountMinor: number }>`
        SELECT reason, status, amount_minor AS "amountMinor" FROM refunds WHERE booking_id = ${bookingId}`.execute(
        t.db,
      )
    ).rows;
  const allocationStatuses = async (bookingId: string) =>
    (
      await sql<{
        status: string;
      }>`SELECT status FROM seat_allocations WHERE booking_id = ${bookingId}
                                    ORDER BY id`.execute(t.db)
    ).rows.map((r) => r.status);

  // ── initiation ──

  it('starts a payment for the booking total and returns a checkout URL', async () => {
    const b = await heldBooking();
    const res = await postPayment(t, user, b.id);
    expect(res.statusCode).toBe(201);
    expect(res.json<PaymentResponse>().payment).toMatchObject({
      bookingId: b.id,
      status: 'PENDING',
      amountMinor: b.totalMinor,
      currency: 'INR',
      checkoutUrl: expect.stringContaining('/fake-checkout/'),
    });
  });

  it('reuses the open payment instead of creating a second one (no accidental double charge)', async () => {
    const b = await heldBooking();
    const first = await startPayment(t, user, b.id);
    const second = await startPayment(t, user, b.id); // different idempotency key
    expect(second.id).toBe(first.id);
    expect(t.provider.calls.createPayment).toBeGreaterThan(0);
  });

  it('only lets the owner pay, and only while the hold is live', async () => {
    const b = await heldBooking();
    const other = await signUp(t.app, t.db);
    expect((await postPayment(t, other, b.id)).statusCode).toBe(404);

    await expireHold(t.db, b.id);
    const expired = await postPayment(t, user, b.id);
    expect(expired.statusCode).toBe(409);
    expect(expired.json()).toMatchObject({ code: 'HOLD_EXPIRED' });
  });

  it('survives the provider being down: 503, then the same key resumes the same payment', async () => {
    const b = await heldBooking();
    t.provider.failNextCreates(1);
    const key = randomUUID();
    const down = await postPayment(t, user, b.id, key);
    expect(down.statusCode).toBe(503);
    expect(down.json()).toMatchObject({ code: 'PAYMENT_PROVIDER_UNAVAILABLE', retryable: true });
    const { rows } = await sql<{
      status: string;
    }>`SELECT status FROM payment_intents WHERE booking_id = ${b.id}`.execute(t.db);
    expect(rows).toEqual([{ status: 'CREATED' }]);

    const retry = await postPayment(t, user, b.id, key);
    expect(retry.statusCode).toBe(201);
    expect(retry.json<PaymentResponse>().payment.status).toBe('PENDING');
  });

  // ── webhooks ──

  it('rejects webhooks with a bad signature and stores nothing', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/v1/payments/webhooks/fake',
      headers: { 'content-type': 'application/json', 'x-signature': 'deadbeef' },
      payload: JSON.stringify({ eventId: 'evt_forged', type: 'payment.succeeded' }),
    });
    expect(res.statusCode).toBe(401);
    const { rows } =
      await sql`SELECT 1 FROM payment_webhook_inbox WHERE provider_event_id = 'evt_forged'`.execute(
        t.db,
      );
    expect(rows).toHaveLength(0);
  });

  it('confirms the booking when the payment succeeds (happy path)', async () => {
    const b = await heldBooking();
    const p = await startPayment(t, user, b.id);
    const hook = await t.provider.completePayment(p.id, 'SUCCEEDED');

    expect((await deliver(t, hook)).json()).toEqual({ received: true, duplicate: false });
    expect((await deliver(t, hook)).json()).toEqual({ received: true, duplicate: true }); // I7
    expect(await processWebhookInbox(deps())).toBe(1);

    expect((await booking(b.id)).status).toBe('CONFIRMED');
    expect(await intent(p.id)).toEqual({ status: 'SUCCEEDED', applied: true, needsReview: false });
    expect(await allocationStatuses(b.id)).toEqual(['CONFIRMED']);
    const view = await t.app.inject({
      method: 'GET',
      url: `/v1/bookings/${(await booking(b.id)).pnr}`,
      headers: { cookie: user.cookie },
    });
    expect(view.json<BookingResponse>().booking).toMatchObject({
      status: 'CONFIRMED',
      holdExpiresAt: null,
    });
  });

  it('ignores a late FAILED event after success and re-processing the same event (out of order, at-least-once)', async () => {
    const b = await heldBooking();
    const p = await startPayment(t, user, b.id);
    await deliver(t, await t.provider.completePayment(p.id, 'SUCCEEDED'));
    await deliver(t, await t.provider.webhook(p.id, 'FAILED'));
    await processWebhookInbox(deps());
    // Force a reprocess of everything (as if processed_at had not been recorded).
    await sql`UPDATE payment_webhook_inbox SET processed_at = NULL`.execute(t.db);
    await processWebhookInbox(deps());

    expect(await intent(p.id)).toMatchObject({ status: 'SUCCEEDED', applied: true });
    const { rows } = await sql<{ n: number }>`SELECT count(*)::int AS n FROM booking_events
      WHERE booking_id = ${b.id} AND to_status = 'CONFIRMED'`.execute(t.db);
    expect(rows[0]!.n).toBe(1);
    // Both events were processed cleanly (none stuck retrying on an error).
    const inbox = await sql<{ processed: boolean; lastError: string | null }>`
      SELECT processed_at IS NOT NULL AS processed, last_error AS "lastError"
      FROM payment_webhook_inbox WHERE payload ->> 'intentId' = ${p.id}`.execute(t.db);
    expect(inbox.rows).toEqual([
      { processed: true, lastError: null },
      { processed: true, lastError: null },
    ]);
  });

  it('keeps the booking HELD after a failed payment so the customer can retry', async () => {
    const b = await heldBooking();
    const p = await startPayment(t, user, b.id);
    await deliver(t, await t.provider.completePayment(p.id, 'FAILED'));
    await processWebhookInbox(deps());
    expect(await intent(p.id)).toMatchObject({ status: 'FAILED' });
    expect((await booking(b.id)).status).toBe('HELD');

    const retry = await startPayment(t, user, b.id);
    expect(retry.id).not.toBe(p.id);
    await deliver(t, await t.provider.completePayment(retry.id, 'SUCCEEDED'));
    await processWebhookInbox(deps());
    expect((await booking(b.id)).status).toBe('CONFIRMED');
  });

  // ── reconciliation ──

  it('confirms a paid booking whose webhook was lost (reconciler is the guarantee)', async () => {
    const b = await heldBooking();
    const p = await startPayment(t, user, b.id);
    await t.provider.completePayment(p.id, 'SUCCEEDED'); // webhook never delivered
    expect(await reconcilePayments(deps(), { olderThanSeconds: 0 })).toBeGreaterThanOrEqual(1);
    expect((await booking(b.id)).status).toBe('CONFIRMED');
  });

  it('fails intents the provider never received', async () => {
    const b = await heldBooking();
    t.provider.failNextCreates(1);
    await postPayment(t, user, b.id); // 503, left CREATED
    await reconcilePayments(deps(), { olderThanSeconds: 0 });
    const { rows } = await sql<{
      status: string;
    }>`SELECT status FROM payment_intents WHERE booking_id = ${b.id}`.execute(t.db);
    expect(rows).toEqual([{ status: 'FAILED' }]);
  });

  // ── late payment ──

  it('re-allocates seats and confirms when payment arrives after expiry and seats are free', async () => {
    const b = await heldBooking(3);
    const p = await startPayment(t, user, b.id);
    await expireHold(t.db, b.id);
    await expireHeldBookings(t.db);
    expect((await booking(b.id)).status).toBe('EXPIRED');

    await deliver(t, await t.provider.completePayment(p.id, 'SUCCEEDED'));
    await processWebhookInbox(deps());
    expect((await booking(b.id)).status).toBe('CONFIRMED');
    expect(await intent(p.id)).toMatchObject({ applied: true });
    expect(await allocationStatuses(b.id)).toEqual(['RELEASED', 'CONFIRMED']);
    const { rows } = await sql<{ reason: string | null }>`SELECT reason FROM booking_events
      WHERE booking_id = ${b.id} AND to_status = 'CONFIRMED'`.execute(t.db);
    expect(rows).toEqual([{ reason: 'late payment: seats re-allocated' }]);
  });

  it('refunds in full when payment arrives after expiry and the seats are gone', async () => {
    const run = await tinyRun(t, 1);
    const b = await createHeldBooking(t.app, user, bookingRequest(run));
    const p = await startPayment(t, user, b.id);
    await expireHold(t.db, b.id);
    const rival = await signUp(t.app, t.db);
    await createHeldBooking(t.app, rival, bookingRequest(run)); // takes the only seat

    await deliver(t, await t.provider.completePayment(p.id, 'SUCCEEDED'));
    await processWebhookInbox(deps());
    expect((await booking(b.id)).status).toBe('HELD'); // swept to EXPIRED later; never confirmed
    expect(await refunds(b.id)).toEqual([
      { reason: 'LATE_PAYMENT_NO_INVENTORY', status: 'PENDING', amountMinor: b.totalMinor },
    ]);

    expect(await executeDueRefunds(deps())).toBe(1);
    expect(await refunds(b.id)).toEqual([
      { reason: 'LATE_PAYMENT_NO_INVENTORY', status: 'SUCCEEDED', amountMinor: b.totalMinor },
    ]);
    // Settling again (e.g. the reconciler) must not create a second refund.
    await sql`UPDATE payment_webhook_inbox SET processed_at = NULL`.execute(t.db);
    await processWebhookInbox(deps());
    expect(await refunds(b.id)).toHaveLength(1);
  });

  // ── double payment and mismatches ──

  it('refunds a second captured payment for an already-paid booking', async () => {
    const b = await heldBooking();
    const first = await startPayment(t, user, b.id);
    await deliver(t, await t.provider.completePayment(first.id, 'FAILED')); // we believe it failed…
    await processWebhookInbox(deps());
    const second = await startPayment(t, user, b.id);
    await deliver(t, await t.provider.completePayment(second.id, 'SUCCEEDED'));
    await processWebhookInbox(deps());
    expect((await booking(b.id)).status).toBe('CONFIRMED');

    await deliver(t, await t.provider.completePayment(first.id, 'SUCCEEDED')); // …but it was captured
    await processWebhookInbox(deps());
    expect(await intent(first.id)).toMatchObject({ status: 'SUCCEEDED', applied: false });
    expect(await refunds(b.id)).toEqual([
      { reason: 'DUPLICATE_PAYMENT', status: 'PENDING', amountMinor: b.totalMinor },
    ]);
  });

  it('flags an amount mismatch for review instead of confirming', async () => {
    const b = await heldBooking();
    const p = await startPayment(t, user, b.id);
    await deliver(t, await t.provider.completePayment(p.id, 'SUCCEEDED', { amountMinor: 1 }));
    await processWebhookInbox(deps());
    expect(await intent(p.id)).toEqual({ status: 'SUCCEEDED', applied: false, needsReview: true });
    expect((await booking(b.id)).status).toBe('HELD');
    const { rows } = await sql<{
      eventType: string;
    }>`SELECT event_type AS "eventType" FROM outbox_events
      WHERE aggregate_id = ${p.id}`.execute(t.db);
    expect(rows).toEqual([{ eventType: 'PaymentNeedsReview' }]);
  });

  // ── refunds ──

  it('retries failed refunds with backoff and marks them FAILED after the last attempt', async () => {
    const run = await tinyRun(t, 1);
    const b = await createHeldBooking(t.app, user, bookingRequest(run));
    const p = await startPayment(t, user, b.id);
    await expireHold(t.db, b.id);
    await createHeldBooking(t.app, await signUp(t.app, t.db), bookingRequest(run));
    await deliver(t, await t.provider.completePayment(p.id, 'SUCCEEDED'));
    await processWebhookInbox(deps());

    // Park other scenarios' pending refunds so only this one consumes the provider's failures.
    await sql`UPDATE refunds SET next_attempt_at = now() + interval '1 day'
              WHERE booking_id <> ${b.id} AND status = 'PENDING'`.execute(t.db);
    t.provider.failNextRefunds(MAX_REFUND_ATTEMPTS);
    for (let i = 0; i < MAX_REFUND_ATTEMPTS; i++) {
      await sql`UPDATE refunds SET next_attempt_at = now() WHERE booking_id = ${b.id}`.execute(
        t.db,
      );
      await executeDueRefunds(deps());
    }
    const { rows } = await sql<{ status: string; attempts: number; lastError: string }>`
      SELECT status, attempts, last_error AS "lastError" FROM refunds WHERE booking_id = ${b.id}`.execute(
      t.db,
    );
    expect(rows).toEqual([
      { status: 'FAILED', attempts: MAX_REFUND_ATTEMPTS, lastError: 'fake refund failure' },
    ]);
    const ev = await sql<{ eventType: string }>`SELECT event_type AS "eventType" FROM outbox_events
      WHERE event_type LIKE 'Refund%' AND payload ->> 'bookingId' = ${b.id} ORDER BY id`.execute(
      t.db,
    );
    expect(ev.rows.map((r) => r.eventType)).toEqual(['RefundRequested', 'RefundFailed']);
    // A FAILED refund no longer counts as returning the money: I4 must flag it.
    expect(await moneyKeptWithoutBooking(t.db)).toEqual([p.id]);
    await sql`UPDATE payment_intents SET needs_review = true WHERE id = ${p.id}`.execute(t.db); // operator takes over
  });

  it('does not retry a refund before its backoff elapses', async () => {
    const run = await tinyRun(t, 1);
    const b = await createHeldBooking(t.app, user, bookingRequest(run));
    const p = await startPayment(t, user, b.id);
    await expireHold(t.db, b.id);
    await createHeldBooking(t.app, await signUp(t.app, t.db), bookingRequest(run));
    await deliver(t, await t.provider.completePayment(p.id, 'SUCCEEDED'));
    await processWebhookInbox(deps());

    // Park other scenarios' pending refunds so only this one consumes the provider's failures.
    await sql`UPDATE refunds SET next_attempt_at = now() + interval '1 day'
              WHERE booking_id <> ${b.id} AND status = 'PENDING'`.execute(t.db);
    t.provider.failNextRefunds(1);
    expect(await executeDueRefunds(deps())).toBe(1); // fails, backs off 30 s
    expect(await executeDueRefunds(deps())).toBe(0); // not due yet
    await sql`UPDATE refunds SET next_attempt_at = now() WHERE booking_id = ${b.id}`.execute(t.db);
    expect(await executeDueRefunds(deps())).toBe(1);
    expect((await refunds(b.id))[0]).toMatchObject({ status: 'SUCCEEDED' });
  });

  // ── I5 ──

  it('never lets refunds exceed the captured amount, even when requested concurrently', async () => {
    const b = await heldBooking();
    const p = await startPayment(t, user, b.id);
    await deliver(t, await t.provider.completePayment(p.id, 'SUCCEEDED'));
    await processWebhookInbox(deps());
    const wide = createDb(t.dbUrl, { maxConnections: 10, onIdleConnectionError: () => {} });
    try {
      const third = Math.floor(b.totalMinor / 3);
      // Five concurrent partial refunds of a third each: at most three may succeed.
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, () =>
          withTransaction(wide, async (tx) => {
            await sql`SELECT 1 FROM bookings WHERE id = ${b.id} FOR UPDATE`.execute(tx); // lock order
            return createRefund(tx, {
              intentId: p.id,
              bookingId: b.id,
              amountMinor: third,
              reason: 'MANUAL',
            });
          }),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
      for (const r of results.filter((x) => x.status === 'rejected')) {
        expect(r.reason).toMatchObject({
          code: 'REFUND_EXCEEDS_CAPTURE',
        });
      }
      const { rows } = await sql<{
        total: number;
      }>`SELECT sum(amount_minor)::int AS total FROM refunds
        WHERE payment_intent_id = ${p.id}`.execute(t.db);
      expect(rows[0]!.total).toBeLessThanOrEqual(b.totalMinor);
    } finally {
      await wide.destroy();
    }
  });
});
