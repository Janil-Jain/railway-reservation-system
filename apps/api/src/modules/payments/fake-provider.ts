import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Redis } from 'ioredis';
import {
  ProviderUnavailableError,
  type PaymentProvider,
  type ProviderPayment,
  type ProviderWebhookEvent,
} from './provider.js';

/** Where the fake keeps its "external" state: memory for tests, Redis to share API and worker. */
export interface FakeProviderStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

export function memoryStore(): FakeProviderStore {
  const m = new Map<string, string>();
  return {
    get: (k) => Promise.resolve(m.get(k) ?? null),
    set: (k, v) => {
      m.set(k, v);
      return Promise.resolve();
    },
  };
}

export function redisStore(redis: Redis): FakeProviderStore {
  return {
    get: (k) => redis.get(`fakepay:${k}`),
    set: async (k, v) => {
      await redis.set(`fakepay:${k}`, v, 'EX', 7 * 24 * 3600);
    },
  };
}

interface StoredPayment {
  providerRef: string;
  amountMinor: number;
  currency: string;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
}

export interface SignedWebhook {
  rawBody: string;
  signature: string;
}

/**
 * A deterministic stand-in for a real gateway (development and tests only). Tests drive it:
 * fail calls, complete payments with any outcome/amount, and obtain signed webhooks to deliver.
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly name = 'fake';
  private failCreates = 0;
  private failRefunds = 0;
  readonly calls = { createPayment: 0, refund: 0 };

  constructor(
    private readonly secret: string,
    private readonly store: FakeProviderStore = memoryStore(),
  ) {}

  /** Makes the next `n` createPayment calls fail as if the gateway timed out. */
  failNextCreates(n = 1) {
    this.failCreates = n;
  }

  failNextRefunds(n = 1) {
    this.failRefunds = n;
  }

  async createPayment(input: { intentId: string; amountMinor: number; currency: string }) {
    this.calls.createPayment++;
    if (this.failCreates > 0) {
      this.failCreates--;
      throw new ProviderUnavailableError('fake gateway timeout');
    }
    const existing = await this.load(input.intentId);
    const providerRef = existing?.providerRef ?? `fakepay_${input.intentId}`;
    if (!existing) {
      await this.save(input.intentId, {
        providerRef,
        amountMinor: input.amountMinor,
        currency: input.currency,
        status: 'PENDING',
      });
    }
    return { providerRef, checkoutUrl: `/fake-checkout/${input.intentId}` };
  }

  async getPayment(intentId: string): Promise<ProviderPayment> {
    const p = await this.load(intentId);
    return p ? { ...p } : { status: 'NOT_FOUND' };
  }

  async refund(input: { refundId: string; providerRef: string; amountMinor: number }) {
    this.calls.refund++;
    if (this.failRefunds > 0) {
      this.failRefunds--;
      throw new ProviderUnavailableError('fake refund failure');
    }
    const key = `refund:${input.refundId}`;
    const existing = await this.store.get(key);
    if (existing) return JSON.parse(existing) as { providerRef: string; status: 'SUCCEEDED' };
    const result = { providerRef: `fakerefund_${input.refundId}`, status: 'SUCCEEDED' as const };
    await this.store.set(key, JSON.stringify(result));
    return result;
  }

  /**
   * Simulates the customer finishing (or failing) payment at the gateway. Returns the signed
   * webhook the gateway would send; the caller decides whether to deliver it (or lose it).
   */
  async completePayment(
    intentId: string,
    outcome: 'SUCCEEDED' | 'FAILED',
    opts: { amountMinor?: number } = {},
  ): Promise<SignedWebhook> {
    const p = await this.load(intentId);
    if (!p) throw new Error(`fake provider: unknown payment ${intentId}`);
    const updated: StoredPayment = {
      ...p,
      status: outcome,
      amountMinor: opts.amountMinor ?? p.amountMinor,
    };
    await this.save(intentId, updated);
    return this.webhookFor(intentId, updated);
  }

  /** A signed webhook for the payment's current state (e.g. to redeliver or reorder). */
  async webhook(intentId: string, outcome?: 'SUCCEEDED' | 'FAILED'): Promise<SignedWebhook> {
    const p = await this.load(intentId);
    if (!p) throw new Error(`fake provider: unknown payment ${intentId}`);
    return this.webhookFor(intentId, outcome ? { ...p, status: outcome } : p);
  }

  sign(rawBody: string): string {
    return createHmac('sha256', this.secret).update(rawBody).digest('hex');
  }

  verifyWebhook(rawBody: string, signature: string | undefined): ProviderWebhookEvent | null {
    if (!signature) return null;
    const expected = Buffer.from(this.sign(rawBody), 'hex');
    const given = Buffer.from(signature, 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    try {
      return JSON.parse(rawBody) as ProviderWebhookEvent;
    } catch {
      return null;
    }
  }

  private webhookFor(intentId: string, p: StoredPayment): SignedWebhook {
    if (p.status === 'PENDING') throw new Error('no webhook for a pending payment');
    const event: ProviderWebhookEvent = {
      eventId: `evt_${randomUUID()}`,
      type: p.status === 'SUCCEEDED' ? 'payment.succeeded' : 'payment.failed',
      intentId,
      providerRef: p.providerRef,
      amountMinor: p.amountMinor,
      currency: p.currency,
    };
    const rawBody = JSON.stringify(event);
    return { rawBody, signature: this.sign(rawBody) };
  }

  private async load(intentId: string): Promise<StoredPayment | null> {
    const raw = await this.store.get(`payment:${intentId}`);
    return raw ? (JSON.parse(raw) as StoredPayment) : null;
  }

  private save(intentId: string, p: StoredPayment) {
    return this.store.set(`payment:${intentId}`, JSON.stringify(p));
  }
}
