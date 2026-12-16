import { AppError, ConflictError } from '../../platform/errors.js';

export class BookingNotPayableError extends ConflictError {
  constructor(bookingStatus: string) {
    super('BOOKING_NOT_PAYABLE', `A ${bookingStatus} booking cannot be paid`, { bookingStatus });
  }
}

export class HoldExpiredError extends ConflictError {
  constructor() {
    super('HOLD_EXPIRED', 'The seat hold has expired; please book again');
  }
}

export class PaymentProviderUnavailableError extends AppError {
  constructor(options?: ErrorOptions) {
    super(
      'PAYMENT_PROVIDER_UNAVAILABLE',
      'The payment provider is unavailable; retry with the same Idempotency-Key',
      503,
      { retryable: true },
      options,
    );
  }
}

export class InvalidWebhookSignatureError extends AppError {
  constructor() {
    super('INVALID_WEBHOOK_SIGNATURE', 'Webhook signature verification failed', 401);
  }
}

/** Invariant I5: refunds can never exceed what was captured. */
export class RefundExceedsCaptureError extends ConflictError {
  constructor(available: number) {
    super('REFUND_EXCEEDS_CAPTURE', 'Refund would exceed the captured amount', { available });
  }
}
