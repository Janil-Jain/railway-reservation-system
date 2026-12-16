import { randomUUID } from 'node:crypto';
import type { CreateBookingRequest, PaymentResponse } from '@railway/shared';
import { sql } from 'kysely';
import {
  processWebhookInbox,
  type PaymentsDeps,
  type SignedWebhook,
} from '../../src/modules/payments/index.js';
import type { Db } from '../../src/platform/db.js';
import type { TestUser } from './auth.js';
import { createHeldBooking } from './booking-fixtures.js';
import type { createTestApp } from './test-app.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

const silent = { info() {}, warn() {}, error() {} };

export function paymentsDeps(t: T, db: Db = t.db): PaymentsDeps {
  return { db, provider: t.provider, holdTtlSeconds: 600, log: silent };
}

export function postPayment(t: T, user: TestUser, bookingId: string, key: string = randomUUID()) {
  return t.app.inject({
    method: 'POST',
    url: `/v1/bookings/${bookingId}/payments`,
    headers: { cookie: user.cookie, 'idempotency-key': key },
  });
}

export async function startPayment(t: T, user: TestUser, bookingId: string) {
  const res = await postPayment(t, user, bookingId);
  if (res.statusCode !== 201) throw new Error(`payment failed to start: ${res.body}`);
  return res.json<PaymentResponse>().payment;
}

export function deliver(t: T, hook: SignedWebhook) {
  return t.app.inject({
    method: 'POST',
    url: '/v1/payments/webhooks/fake',
    headers: { 'content-type': 'application/json', 'x-signature': hook.signature },
    payload: hook.rawBody,
  });
}

/**
 * Invariant I4 as a query: every captured payment is applied to its booking, refunded (pending
 * or done), or flagged for review. Returns the offending intent ids.
 */
export async function moneyKeptWithoutBooking(db: Db): Promise<string[]> {
  const { rows } = await sql<{ id: string }>`
    SELECT i.id FROM payment_intents i
    WHERE i.status = 'SUCCEEDED' AND NOT i.applied AND NOT i.needs_review
      AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.payment_intent_id = i.id AND r.status <> 'FAILED')`.execute(
    db,
  );
  return rows.map((r) => r.id);
}

/** Makes a booking's hold overdue (booking and allocations). */
export function expireHold(db: Db, bookingId: string) {
  return sql`WITH b AS (UPDATE bookings SET hold_expires_at = now() - interval '1 second'
                        WHERE id = ${bookingId} RETURNING id)
             UPDATE seat_allocations SET expires_at = now() - interval '1 second'
             WHERE booking_id IN (SELECT id FROM b) AND status = 'HELD'`.execute(db);
}

/** Books, pays and settles through the real flow; returns the CONFIRMED booking id and payment. */
export async function confirmedBooking(t: T, user: TestUser, body: CreateBookingRequest) {
  const booking = await createHeldBooking(t.app, user, body);
  const payment = await startPayment(t, user, booking.id);
  await deliver(t, await t.provider.completePayment(payment.id, 'SUCCEEDED'));
  await processWebhookInbox(paymentsDeps(t));
  return { booking, payment };
}
