import { sql } from 'kysely';
import { jsonb, type DbOrTx } from '../../platform/db.js';
import type { RefundReason } from './schema.js';
import './schema.js';

const intentColumns = [
  'id',
  'bookingId',
  'provider',
  'providerRef',
  'checkoutUrl',
  'amountMinor',
  'currency',
  'status',
  'applied',
  'needsReview',
] as const;

export function findIntent(db: DbOrTx, id: string) {
  return db
    .selectFrom('paymentIntents')
    .select(intentColumns)
    .where('id', '=', id)
    .executeTakeFirst();
}

export function lockIntent(db: DbOrTx, id: string) {
  return db
    .selectFrom('paymentIntents')
    .select(intentColumns)
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
}

export function findOpenIntent(db: DbOrTx, bookingId: string) {
  return db
    .selectFrom('paymentIntents')
    .select(intentColumns)
    .where('bookingId', '=', bookingId)
    .where('status', 'in', ['CREATED', 'PENDING'])
    .executeTakeFirst();
}

export function hasAppliedIntent(db: DbOrTx, bookingId: string) {
  return db
    .selectFrom('paymentIntents')
    .select('id')
    .where('bookingId', '=', bookingId)
    .where('applied', '=', true)
    .executeTakeFirst()
    .then(Boolean);
}

export function insertIntent(
  db: DbOrTx,
  i: { bookingId: string; provider: string; amountMinor: number; currency: string },
) {
  return db
    .insertInto('paymentIntents')
    .values({ ...i, status: 'CREATED', providerRef: null, checkoutUrl: null })
    .returning('id')
    .executeTakeFirstOrThrow();
}

export async function markSubmitted(
  db: DbOrTx,
  id: string,
  providerRef: string,
  checkoutUrl: string,
): Promise<void> {
  await db
    .updateTable('paymentIntents')
    .set({ status: 'PENDING', providerRef, checkoutUrl, updatedAt: sql`now()` })
    .where('id', '=', id)
    .where('status', '=', 'CREATED')
    .execute();
}

export async function markFailed(db: DbOrTx, id: string): Promise<boolean> {
  const res = await db
    .updateTable('paymentIntents')
    .set({ status: 'FAILED', updatedAt: sql`now()` })
    .where('id', '=', id)
    .where('status', 'in', ['CREATED', 'PENDING'])
    .executeTakeFirst();
  return res.numUpdatedRows === 1n;
}

export async function markSucceeded(
  db: DbOrTx,
  id: string,
  change: { providerRef: string; applied?: boolean; needsReview?: boolean },
): Promise<void> {
  await db
    .updateTable('paymentIntents')
    .set({ status: 'SUCCEEDED', updatedAt: sql`now()`, ...change })
    .where('id', '=', id)
    .execute();
}

export async function touchChecked(db: DbOrTx, id: string): Promise<void> {
  await db
    .updateTable('paymentIntents')
    .set({ lastCheckedAt: sql`now()` })
    .where('id', '=', id)
    .execute();
}

/**
 * Intents the reconciler should look at: unsettled ones older than `olderThanSeconds`, and
 * captured ones that were neither applied, refunded nor flagged (a crash mid-settlement).
 */
export function findIntentsToReconcile(db: DbOrTx, olderThanSeconds: number, limit: number) {
  return db
    .selectFrom('paymentIntents as i')
    .select(['i.id', 'i.status'])
    .where('i.createdAt', '<=', sql<Date>`now() - make_interval(secs => ${olderThanSeconds})`)
    .where((eb) =>
      eb.or([
        eb('i.lastCheckedAt', 'is', null),
        eb('i.lastCheckedAt', '<', sql<Date>`now() - interval '30 seconds'`),
      ]),
    )
    .where((eb) =>
      eb.or([
        eb('i.status', 'in', ['CREATED', 'PENDING']),
        eb.and([
          eb('i.status', '=', 'SUCCEEDED'),
          eb('i.applied', '=', false),
          eb('i.needsReview', '=', false),
          eb.not(
            eb.exists(
              eb
                .selectFrom('refunds as r')
                .select('r.id')
                .whereRef('r.paymentIntentId', '=', 'i.id'),
            ),
          ),
        ]),
      ]),
    )
    .orderBy('i.createdAt')
    .limit(limit)
    .execute();
}

// ───────────── webhook inbox ─────────────

export async function insertWebhook(
  db: DbOrTx,
  w: { provider: string; providerEventId: string; payload: unknown },
): Promise<boolean> {
  const row = await db
    .insertInto('paymentWebhookInbox')
    .values({ provider: w.provider, providerEventId: w.providerEventId, payload: jsonb(w.payload) })
    .onConflict((oc) => oc.constraint('payment_webhook_inbox_event_key').doNothing())
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

export function findUnprocessedWebhooks(db: DbOrTx, limit: number) {
  return db
    .selectFrom('paymentWebhookInbox')
    .select(['id', 'payload', 'attempts'])
    .where('processedAt', 'is', null)
    .orderBy('id')
    .limit(limit)
    .execute();
}

export async function markWebhookProcessed(db: DbOrTx, id: number, error?: string): Promise<void> {
  await db
    .updateTable('paymentWebhookInbox')
    .set({ processedAt: sql`now()`, lastError: error ?? null })
    .where('id', '=', id)
    .where('processedAt', 'is', null)
    .execute();
}

export async function markWebhookFailedAttempt(
  db: DbOrTx,
  id: number,
  error: string,
): Promise<void> {
  await db
    .updateTable('paymentWebhookInbox')
    .set({ attempts: sql`attempts + 1`, lastError: error })
    .where('id', '=', id)
    .execute();
}

// ───────────── refunds ─────────────

export async function sumActiveRefunds(db: DbOrTx, intentId: string): Promise<number> {
  const row = await db
    .selectFrom('refunds')
    .select(sql<number>`coalesce(sum(amount_minor), 0)::bigint`.as('total'))
    .where('paymentIntentId', '=', intentId)
    .where('status', '<>', 'FAILED')
    .executeTakeFirstOrThrow();
  return row.total;
}

export function insertRefund(
  db: DbOrTx,
  r: { paymentIntentId: string; bookingId: string; amountMinor: number; reason: RefundReason },
) {
  return db
    .insertInto('refunds')
    .values(r)
    .onConflict((oc) =>
      oc
        .column('paymentIntentId')
        .where('reason', 'in', ['LATE_PAYMENT_NO_INVENTORY', 'DUPLICATE_PAYMENT'])
        .doNothing(),
    )
    .returning('id')
    .executeTakeFirst();
}

/** Claims one due refund: bumps attempts and pushes next_attempt_at out as a lease/backoff. */
export function claimDueRefund(db: DbOrTx) {
  return db
    .selectFrom('refunds as r')
    .innerJoin('paymentIntents as i', 'i.id', 'r.paymentIntentId')
    .select(['r.id', 'r.amountMinor', 'r.attempts', 'r.bookingId', 'i.providerRef'])
    .where('r.status', '=', 'PENDING')
    .where('r.nextAttemptAt', '<=', sql<Date>`now()`)
    .orderBy('r.nextAttemptAt')
    .limit(1)
    .forUpdate('r')
    .skipLocked()
    .executeTakeFirst();
}

export async function leaseRefund(db: DbOrTx, id: string, backoffSeconds: number): Promise<void> {
  await db
    .updateTable('refunds')
    .set({
      attempts: sql`attempts + 1`,
      nextAttemptAt: sql`now() + make_interval(secs => ${backoffSeconds})`,
      updatedAt: sql`now()`,
    })
    .where('id', '=', id)
    .execute();
}

export async function finishRefund(
  db: DbOrTx,
  id: string,
  change: { status: 'SUCCEEDED'; providerRef: string } | { status: 'FAILED'; lastError: string },
): Promise<boolean> {
  const res = await db
    .updateTable('refunds')
    .set({ ...change, updatedAt: sql`now()` })
    .where('id', '=', id)
    .where('status', '=', 'PENDING')
    .executeTakeFirst();
  return res.numUpdatedRows === 1n;
}

export async function noteRefundError(db: DbOrTx, id: string, error: string): Promise<void> {
  await db
    .updateTable('refunds')
    .set({ lastError: error, updatedAt: sql`now()` })
    .where('id', '=', id)
    .execute();
}

export function findAppliedIntent(db: DbOrTx, bookingId: string) {
  return db
    .selectFrom('paymentIntents')
    .select(['id', 'amountMinor'])
    .where('bookingId', '=', bookingId)
    .where('applied', '=', true)
    .executeTakeFirst();
}

export function findRefundsForBookings(db: DbOrTx, bookingIds: readonly string[]) {
  if (bookingIds.length === 0) return Promise.resolve([]);
  return db
    .selectFrom('refunds')
    .select(['id', 'bookingId', 'amountMinor', 'reason', 'status'])
    .where('bookingId', 'in', bookingIds)
    .orderBy('createdAt')
    .execute();
}
