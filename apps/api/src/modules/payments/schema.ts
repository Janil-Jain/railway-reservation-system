import type { PaymentStatus } from '@railway/shared';
import type { ColumnType, Generated } from 'kysely';

export type RefundReason =
  | 'PASSENGER_CANCELLED'
  | 'LATE_PAYMENT_NO_INVENTORY'
  | 'DUPLICATE_PAYMENT'
  | 'RUN_CANCELLED'
  | 'MANUAL';

export interface PaymentIntentsTable {
  id: Generated<string>;
  bookingId: string;
  provider: string;
  providerRef: string | null;
  checkoutUrl: string | null;
  amountMinor: number;
  currency: string;
  status: PaymentStatus;
  applied: ColumnType<boolean, boolean | undefined, boolean>;
  needsReview: ColumnType<boolean, boolean | undefined, boolean>;
  lastCheckedAt: ColumnType<Date | null, unknown, unknown>;
  createdAt: ColumnType<Date, never, never>;
  updatedAt: ColumnType<Date, never, unknown>;
}

export interface PaymentWebhookInboxTable {
  id: Generated<number>;
  provider: string;
  providerEventId: string;
  payload: unknown;
  receivedAt: ColumnType<Date, never, never>;
  processedAt: ColumnType<Date | null, never, unknown>;
  attempts: ColumnType<number, never, unknown>;
  lastError: ColumnType<string | null, never, string | null>;
}

export interface RefundsTable {
  id: Generated<string>;
  paymentIntentId: string;
  bookingId: string;
  amountMinor: number;
  reason: RefundReason;
  status: ColumnType<'PENDING' | 'SUCCEEDED' | 'FAILED', never, 'PENDING' | 'SUCCEEDED' | 'FAILED'>;
  providerRef: ColumnType<string | null, never, string | null>;
  attempts: ColumnType<number, never, unknown>;
  nextAttemptAt: ColumnType<Date, never, unknown>;
  lastError: ColumnType<string | null, never, string | null>;
  createdAt: ColumnType<Date, never, never>;
  updatedAt: ColumnType<Date, never, unknown>;
}

declare module '../../platform/db.js' {
  interface Database {
    paymentIntents: PaymentIntentsTable;
    paymentWebhookInbox: PaymentWebhookInboxTable;
    refunds: RefundsTable;
  }
}
