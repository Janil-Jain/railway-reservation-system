import type { PaymentView, User } from '@railway/shared';
import type { Db, Tx } from '../../platform/db.js';
import { NotFoundError } from '../../platform/errors.js';
import { executeIdempotent, type IdempotencyRequest } from '../../platform/idempotency.js';
import { emitEvent } from '../../platform/outbox.js';
import { withTransaction } from '../../platform/tx.js';
import {
  BookingNotFoundError,
  confirmHeldBooking,
  lockBookingForPayment,
  reallocateAndConfirm,
} from '../booking/index.js';
import {
  BookingNotPayableError,
  HoldExpiredError,
  InvalidWebhookSignatureError,
  PaymentProviderUnavailableError,
  RefundExceedsCaptureError,
} from './errors.js';
import type { PaymentProvider, ProviderWebhookEvent } from './provider.js';
import * as repo from './repository.js';
import type { RefundReason } from './schema.js';

export interface Logger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface PaymentsDeps {
  db: Db;
  provider: PaymentProvider;
  holdTtlSeconds: number;
  log: Logger;
}

const ACTOR = 'system:payments';
export const MAX_REFUND_ATTEMPTS = 8;

// ───────────── initiation ─────────────

/**
 * Starts (or resumes) paying for a HELD booking — two phases, booking-invariants.md §6:
 *  1. In a transaction (completing the idempotency key): lock the booking, check it is payable,
 *     reuse the open intent or create one (CREATED).
 *  2. After commit, outside any transaction: submit to the provider using the intent id as the
 *     provider's idempotency key. Runs on every call, including replays, so a crash or timeout
 *     between the phases heals on retry (and the reconciler covers clients that never retry).
 */
export async function initiatePayment(
  deps: PaymentsDeps,
  user: User,
  bookingId: string,
  idem: IdempotencyRequest,
): Promise<{ statusCode: number; payment: PaymentView }> {
  const phase1 = await executeIdempotent(deps.db, idem, async (tx) => {
    const booking = await lockBookingForPayment(tx, bookingId);
    if (!booking || booking.userId !== user.id) throw new BookingNotFoundError();
    if (booking.status !== 'HELD') throw new BookingNotPayableError(booking.status);
    if (!booking.holdLive) throw new HoldExpiredError();

    const open = await repo.findOpenIntent(tx, bookingId);
    const intentId =
      open?.id ??
      (
        await repo.insertIntent(tx, {
          bookingId,
          provider: deps.provider.name,
          amountMinor: booking.totalMinor,
          currency: booking.currency,
        })
      ).id;
    return { statusCode: 201, body: { intentId } };
  });
  const { intentId } = phase1.body as { intentId: string };
  await submitToProvider(deps, intentId);
  return { statusCode: phase1.statusCode, payment: await paymentView(deps.db, intentId) };
}

async function submitToProvider(deps: PaymentsDeps, intentId: string): Promise<void> {
  const intent = await repo.findIntent(deps.db, intentId);
  if (intent?.status !== 'CREATED') return; // already submitted or settled
  let submitted;
  try {
    submitted = await deps.provider.createPayment({
      intentId,
      amountMinor: intent.amountMinor,
      currency: intent.currency,
      description: `Booking ${intent.bookingId}`,
    });
  } catch (err) {
    deps.log.warn({ err, intentId }, 'payment provider createPayment failed');
    throw new PaymentProviderUnavailableError({ cause: err });
  }
  await repo.markSubmitted(deps.db, intentId, submitted.providerRef, submitted.checkoutUrl);
}

export async function paymentView(db: Db | Tx, intentId: string): Promise<PaymentView> {
  const i = await repo.findIntent(db, intentId);
  if (!i) throw new NotFoundError('Payment');
  return {
    id: i.id,
    bookingId: i.bookingId,
    status: i.status,
    amountMinor: i.amountMinor,
    currency: 'INR',
    checkoutUrl: i.checkoutUrl,
  };
}

// ───────────── webhooks ─────────────

/**
 * Verifies and stores a provider webhook (deduplicated by event id, invariant I7). Processing is
 * done separately by processWebhookInbox so the provider gets a fast 200.
 */
export async function ingestWebhook(
  deps: Pick<PaymentsDeps, 'db' | 'provider'>,
  rawBody: string,
  signature: string | undefined,
): Promise<{ duplicate: boolean }> {
  const event = deps.provider.verifyWebhook(rawBody, signature);
  if (!event) throw new InvalidWebhookSignatureError();
  const inserted = await repo.insertWebhook(deps.db, {
    provider: deps.provider.name,
    providerEventId: event.eventId,
    payload: event,
  });
  return { duplicate: !inserted };
}

/** Processes stored webhooks. Settlement is idempotent, so concurrent processors are harmless. */
export async function processWebhookInbox(deps: PaymentsDeps, limit = 20): Promise<number> {
  const rows = await repo.findUnprocessedWebhooks(deps.db, limit);
  let processed = 0;
  for (const row of rows) {
    const event = row.payload as ProviderWebhookEvent;
    try {
      const outcome = await settlePayment(deps, {
        intentId: event.intentId,
        outcome: event.type === 'payment.succeeded' ? 'SUCCEEDED' : 'FAILED',
        providerRef: event.providerRef,
        amountMinor: event.amountMinor,
        currency: event.currency,
      });
      await repo.markWebhookProcessed(
        deps.db,
        row.id,
        outcome === 'UNKNOWN_INTENT' ? outcome : undefined,
      );
      processed++;
    } catch (err) {
      deps.log.error({ err, webhookId: row.id }, 'webhook processing failed; will retry');
      await repo.markWebhookFailedAttempt(deps.db, row.id, String(err));
    }
  }
  return processed;
}

// ───────────── settlement (the core) ─────────────

export interface PaymentResult {
  intentId: string;
  outcome: 'SUCCEEDED' | 'FAILED';
  providerRef: string;
  amountMinor: number;
  currency: string;
}

export type SettlementOutcome =
  | 'CONFIRMED'
  | 'ALREADY_SETTLED'
  | 'FAILED'
  | 'IGNORED'
  | 'NEEDS_REVIEW'
  | 'REFUNDED'
  | 'UNKNOWN_INTENT';

/**
 * Applies a provider's verdict to an intent and its booking. Idempotent and safe to run
 * concurrently (every path starts by locking the booking). Never keeps money silently (I4):
 * a captured payment ends up applied to the booking, refunded, or flagged for review.
 */
export async function settlePayment(
  deps: PaymentsDeps,
  r: PaymentResult,
): Promise<SettlementOutcome> {
  const intent = await repo.findIntent(deps.db, r.intentId);
  if (!intent) {
    deps.log.error({ intentId: r.intentId }, 'payment result for unknown intent');
    return 'UNKNOWN_INTENT';
  }
  const bookingId = intent.bookingId;

  if (r.outcome === 'FAILED') {
    // A failure never overrides a success (out-of-order delivery): markFailed only moves
    // CREATED/PENDING. The booking stays HELD so the customer can try again before expiry.
    return withTransaction(deps.db, async (tx) => {
      await lockBookingForPayment(tx, bookingId);
      return (await repo.markFailed(tx, r.intentId)) ? 'FAILED' : 'IGNORED';
    });
  }

  // Step A — booking → allocations → intent (lock order).
  const stepA = await withTransaction(deps.db, async (tx) => {
    await lockBookingForPayment(tx, bookingId);
    const cur = await repo.findIntent(tx, r.intentId); // serialized by the booking lock
    if (!cur) throw new Error('intent vanished');
    if (cur.applied || cur.needsReview) return 'ALREADY_SETTLED' as const;
    if (cur.status === 'SUCCEEDED' && (await repo.sumActiveRefunds(tx, cur.id)) > 0) {
      return 'ALREADY_SETTLED' as const;
    }

    if (r.amountMinor !== cur.amountMinor || r.currency !== cur.currency) {
      await repo.markSucceeded(tx, cur.id, { providerRef: r.providerRef, needsReview: true });
      await emitEvent(tx, {
        eventType: 'PaymentNeedsReview',
        aggregateType: 'payment',
        aggregateId: cur.id,
        payload: {
          intentId: cur.id,
          bookingId,
          expected: cur.amountMinor,
          captured: r.amountMinor,
          currency: r.currency,
        },
      });
      deps.log.error(
        { intentId: cur.id, expected: cur.amountMinor, captured: r.amountMinor },
        'payment amount mismatch',
      );
      return 'NEEDS_REVIEW' as const;
    }

    const confirmed = await confirmHeldBooking(tx, bookingId, ACTOR);
    if (confirmed === 'CONFIRMED') {
      await repo.markSucceeded(tx, cur.id, { providerRef: r.providerRef, applied: true });
      return 'CONFIRMED' as const;
    }
    await repo.markSucceeded(tx, cur.id, { providerRef: r.providerRef });
    if (await repo.hasAppliedIntent(tx, bookingId)) {
      // The booking was already paid by another payment: give this money back.
      await createRefund(tx, {
        intentId: cur.id,
        bookingId,
        amountMinor: cur.amountMinor,
        reason: 'DUPLICATE_PAYMENT',
      });
      return 'REFUNDED' as const;
    }
    return 'LATE' as const;
  });
  if (stepA !== 'LATE') return stepA;

  // Step B — late payment: re-allocate in a fresh transaction (advisory lock before booking).
  const realloc = await reallocateAndConfirm(
    deps.db,
    { bookingId, actor: ACTOR, holdTtlSeconds: deps.holdTtlSeconds },
    (tx) => repo.markSucceeded(tx, r.intentId, { providerRef: r.providerRef, applied: true }),
  );
  if (realloc === 'CONFIRMED') return 'CONFIRMED';

  // Step C — no seats (or no longer bookable): refund in full.
  return withTransaction(deps.db, async (tx) => {
    await lockBookingForPayment(tx, bookingId);
    const cur = await repo.findIntent(tx, r.intentId);
    if (!cur || cur.applied) return 'ALREADY_SETTLED' as const;
    const reason: RefundReason = (await repo.hasAppliedIntent(tx, bookingId))
      ? 'DUPLICATE_PAYMENT'
      : 'LATE_PAYMENT_NO_INVENTORY';
    await createRefund(tx, { intentId: cur.id, bookingId, amountMinor: cur.amountMinor, reason });
    return 'REFUNDED' as const;
  });
}

/**
 * Records a refund to be executed by the refund executor. Locks the intent (lock order: after
 * booking and allocations) and enforces Σ refunds ≤ captured (I5). Automatic whole-payment
 * refunds are created at most once per payment (unique index).
 */
export async function createRefund(
  tx: Tx,
  r: { intentId: string; bookingId: string; amountMinor: number; reason: RefundReason },
): Promise<string | undefined> {
  const intent = await repo.lockIntent(tx, r.intentId);
  if (intent?.status !== 'SUCCEEDED')
    throw new Error(`cannot refund intent ${r.intentId}: not captured`);
  const already = await repo.sumActiveRefunds(tx, r.intentId);
  if (already + r.amountMinor > intent.amountMinor) {
    throw new RefundExceedsCaptureError(intent.amountMinor - already);
  }
  const row = await repo.insertRefund(tx, {
    paymentIntentId: r.intentId,
    bookingId: r.bookingId,
    amountMinor: r.amountMinor,
    reason: r.reason,
  });
  if (row) {
    await emitEvent(tx, {
      eventType: 'RefundRequested',
      aggregateType: 'refund',
      aggregateId: row.id,
      payload: {
        refundId: row.id,
        intentId: r.intentId,
        bookingId: r.bookingId,
        amountMinor: r.amountMinor,
        reason: r.reason,
      },
    });
  }
  return row?.id;
}

// ───────────── reconciler ─────────────

/**
 * Webhooks are an optimisation; this is the guarantee. Asks the provider about intents that have
 * been unsettled for a while (or captured but left unapplied by a crash) and settles them.
 */
export async function reconcilePayments(
  deps: PaymentsDeps,
  opts: { olderThanSeconds: number; limit?: number },
): Promise<number> {
  const candidates = await repo.findIntentsToReconcile(
    deps.db,
    opts.olderThanSeconds,
    opts.limit ?? 50,
  );
  let settled = 0;
  for (const c of candidates) {
    let p;
    try {
      p = await deps.provider.getPayment(c.id);
    } catch (err) {
      deps.log.warn({ err, intentId: c.id }, 'reconciler: provider lookup failed');
      continue;
    }
    if (p.status === 'NOT_FOUND') {
      // The provider never received it (crash/timeout before submission completed).
      if (
        c.status === 'CREATED' &&
        (await withTransaction(deps.db, (tx) => repo.markFailed(tx, c.id)))
      )
        settled++;
      else if (c.status !== 'CREATED')
        deps.log.error(
          { intentId: c.id },
          'reconciler: provider has no record of a submitted payment',
        );
    } else if (p.status === 'SUCCEEDED' || p.status === 'FAILED') {
      const outcome = await settlePayment(deps, {
        intentId: c.id,
        outcome: p.status,
        providerRef: p.providerRef,
        amountMinor: p.amountMinor,
        currency: p.currency,
      });
      if (outcome !== 'IGNORED' && outcome !== 'ALREADY_SETTLED') settled++;
    }
    await repo.touchChecked(deps.db, c.id);
  }
  return settled;
}

// ───────────── refund executor ─────────────

/** Exponential backoff for refund retries: 30 s, 60 s, … capped at 1 h. */
export function refundBackoffSeconds(attempt: number): number {
  return Math.min(30 * 2 ** Math.max(0, attempt - 1), 3600);
}

/**
 * Executes due refunds at the provider, one per transaction claim (the provider call happens
 * between transactions). The refund id is the provider idempotency key, so a crash after the
 * provider call but before recording it simply repeats the (idempotent) call later.
 */
export async function executeDueRefunds(deps: PaymentsDeps, limit = 20): Promise<number> {
  let handled = 0;
  for (; handled < limit; handled++) {
    const claim = await withTransaction(deps.db, async (tx) => {
      const r = await repo.claimDueRefund(tx);
      if (!r) return undefined;
      await repo.leaseRefund(tx, r.id, refundBackoffSeconds(r.attempts + 1));
      return { ...r, attempt: r.attempts + 1 };
    });
    if (!claim) break;

    try {
      if (!claim.providerRef) throw new Error('payment has no provider reference');
      const res = await deps.provider.refund({
        refundId: claim.id,
        providerRef: claim.providerRef,
        amountMinor: claim.amountMinor,
      });
      if (res.status === 'SUCCEEDED') {
        await withTransaction(deps.db, async (tx) => {
          if (
            await repo.finishRefund(tx, claim.id, {
              status: 'SUCCEEDED',
              providerRef: res.providerRef,
            })
          ) {
            await emitEvent(tx, {
              eventType: 'RefundSucceeded',
              aggregateType: 'refund',
              aggregateId: claim.id,
              payload: {
                refundId: claim.id,
                bookingId: claim.bookingId,
                amountMinor: claim.amountMinor,
              },
            });
          }
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (claim.attempt >= MAX_REFUND_ATTEMPTS) {
        deps.log.error(
          { err, refundId: claim.id },
          'refund failed permanently; operator action required',
        );
        await withTransaction(deps.db, async (tx) => {
          if (await repo.finishRefund(tx, claim.id, { status: 'FAILED', lastError: message })) {
            await emitEvent(tx, {
              eventType: 'RefundFailed',
              aggregateType: 'refund',
              aggregateId: claim.id,
              payload: {
                refundId: claim.id,
                bookingId: claim.bookingId,
                amountMinor: claim.amountMinor,
                error: message,
              },
            });
          }
        });
      } else {
        deps.log.warn(
          { err, refundId: claim.id, attempt: claim.attempt },
          'refund attempt failed; will retry',
        );
        await repo.noteRefundError(deps.db, claim.id, message);
      }
    }
  }
  return handled;
}

// ───────────── ports for the booking module ─────────────

/**
 * Refunds part of the payment that paid for a booking (cancellations). Runs in the caller's
 * transaction, which already holds the booking lock; createRefund enforces I5.
 */
export async function requestBookingRefund(
  tx: Tx,
  input: { bookingId: string; amountMinor: number; reason: 'PASSENGER_CANCELLED' | 'RUN_CANCELLED' },
): Promise<void> {
  const intent = await repo.findAppliedIntent(tx, input.bookingId);
  if (!intent) throw new Error(`booking ${input.bookingId} has no applied payment to refund`);
  await createRefund(tx, { intentId: intent.id, ...input });
}

export function refundsForBookings(db: Db | Tx, bookingIds: readonly string[]) {
  return repo.findRefundsForBookings(db, bookingIds);
}
