import { z } from 'zod';

export const PaymentStatus = z.enum(['CREATED', 'PENDING', 'SUCCEEDED', 'FAILED']);
export type PaymentStatus = z.infer<typeof PaymentStatus>;

export const PaymentView = z.object({
  id: z.uuid(),
  bookingId: z.uuid(),
  status: PaymentStatus,
  amountMinor: z.number().int(),
  currency: z.literal('INR'),
  /** Where to send the customer to pay; null until the provider accepted the payment. */
  checkoutUrl: z.string().nullable(),
});
export type PaymentView = z.infer<typeof PaymentView>;

export const PaymentResponse = z.object({ payment: PaymentView });
export type PaymentResponse = z.infer<typeof PaymentResponse>;
