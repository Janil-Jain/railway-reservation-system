/**
 * payments — public API. Payment intents, provider integration, webhooks, reconciliation and
 * refunds. Depends on booking's public API for settlement (never the other way round).
 */
import type { PeriodicTask } from '../../platform/periodic.js';
import {
  executeDueRefunds,
  processWebhookInbox,
  reconcilePayments,
  type PaymentsDeps,
} from './service.js';

export {
  FakePaymentProvider,
  memoryStore,
  redisStore,
  type SignedWebhook,
} from './fake-provider.js';
export type { PaymentProvider } from './provider.js';
export { paymentRoutes, type PaymentRouteDeps } from './routes.js';
export {
  createRefund,
  executeDueRefunds,
  MAX_REFUND_ATTEMPTS,
  processWebhookInbox,
  reconcilePayments,
  refundsForBookings,
  requestBookingRefund,
  settlePayment,
  type PaymentsDeps,
} from './service.js';

/** Background work: webhook processing (fast path), reconciliation (guarantee), refunds. */
export function paymentTasks(deps: PaymentsDeps, reconcileAfterSeconds: number): PeriodicTask[] {
  return [
    { name: 'payment-webhooks', everyMs: 1_000, run: () => processWebhookInbox(deps) },
    {
      name: 'payment-reconciler',
      everyMs: 30_000,
      run: () => reconcilePayments(deps, { olderThanSeconds: reconcileAfterSeconds }),
    },
    { name: 'refund-executor', everyMs: 10_000, run: () => executeDueRefunds(deps) },
  ];
}
