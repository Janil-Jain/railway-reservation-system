import { PaymentResponse } from '@railway/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { idempotencyRequest } from '../../platform/http/idempotent-route.js';
import { currentUser, requireUser } from '../identity/index.js';
import { FakePaymentProvider } from './fake-provider.js';
import * as service from './service.js';

export interface PaymentRouteDeps extends service.PaymentsDeps {
  /** Mount the fake checkout used by local development (never in production). */
  enableFakeCheckout: boolean;
}

export function paymentRoutes(deps: PaymentRouteDeps) {
  return async (app: FastifyInstance) => {
    const r = app.withTypeProvider<ZodTypeProvider>();

    r.post(
      '/bookings/:id/payments',
      {
        schema: { params: z.object({ id: z.uuid() }), response: { 201: PaymentResponse } },
        preHandler: requireUser,
      },
      async (req, reply) => {
        const user = currentUser(req);
        const { payment } = await service.initiatePayment(
          deps,
          user,
          req.params.id,
          idempotencyRequest(req, `user:${user.id}`),
        );
        // Always 201: the first call created the intent; replays return the same one.
        return reply.code(201).send({ payment });
      },
    );

    // Webhooks need the exact bytes the provider signed, so this scope keeps the body raw.
    await app.register((scope) => {
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser('*', { parseAs: 'string' }, (_req, body, done) => {
        done(null, body);
      });
      scope.post(`/payments/webhooks/${deps.provider.name}`, async (req) => {
        const signature = req.headers['x-signature'];
        return {
          received: true,
          ...(await service.ingestWebhook(
            deps,
            typeof req.body === 'string' ? req.body : '',
            typeof signature === 'string' ? signature : undefined,
          )),
        };
      });
    });

    const fake = deps.provider instanceof FakePaymentProvider ? deps.provider : undefined;
    if (deps.enableFakeCheckout && fake) {
      // Stands in for the gateway's hosted checkout page in development.
      r.post(
        '/dev/fake-checkout/:intentId',
        {
          schema: {
            params: z.object({ intentId: z.uuid() }),
            body: z.object({ outcome: z.enum(['SUCCEEDED', 'FAILED']) }),
          },
        },
        async (req) => {
          const hook = await fake.completePayment(req.params.intentId, req.body.outcome);
          return service.ingestWebhook(deps, hook.rawBody, hook.signature);
        },
      );
    }
  };
}
