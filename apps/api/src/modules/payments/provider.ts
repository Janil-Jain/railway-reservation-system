/**
 * Payment provider port. Every call is idempotent on OUR id (intent id / refund id), so it is safe
 * to repeat after a timeout or crash. Implementations must never be called inside a DB transaction.
 */
export interface PaymentProvider {
  readonly name: string;
  createPayment(input: {
    intentId: string;
    amountMinor: number;
    currency: string;
    description: string;
  }): Promise<{ providerRef: string; checkoutUrl: string }>;
  getPayment(intentId: string): Promise<ProviderPayment>;
  refund(input: {
    refundId: string;
    providerRef: string;
    amountMinor: number;
  }): Promise<{ providerRef: string; status: 'SUCCEEDED' | 'PENDING' }>;
  /** Returns the event if the signature is valid, otherwise null. */
  verifyWebhook(rawBody: string, signature: string | undefined): ProviderWebhookEvent | null;
}

export type ProviderPayment =
  | { status: 'NOT_FOUND' }
  | {
      status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
      providerRef: string;
      amountMinor: number;
      currency: string;
    };

export interface ProviderWebhookEvent {
  eventId: string;
  type: 'payment.succeeded' | 'payment.failed';
  intentId: string;
  providerRef: string;
  amountMinor: number;
  currency: string;
}

/** The provider could not be reached or returned an error: safe to retry later. */
export class ProviderUnavailableError extends Error {
  constructor(message = 'payment provider unavailable', options?: ErrorOptions) {
    super(message, options);
    this.name = 'ProviderUnavailableError';
  }
}
