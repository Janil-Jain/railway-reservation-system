import { RegisterRequest, LoginRequest, UserResponse, type User } from '@railway/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { ForbiddenError, UnauthenticatedError } from '../../platform/errors.js';
import * as service from './service.js';

export const SESSION_COOKIE = 'sid';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the identity onRequest hook when a valid session cookie is present. */
    authUser: User | null;
  }
}

export interface RegisterIdentityOptions extends service.IdentityDeps {
  secureCookies: boolean;
}

/**
 * Installs session resolution for EVERY route (root-level hook) and mounts /v1/auth + /v1/me.
 * Must be called on the root instance, before other modules' routes are registered.
 */
export async function registerIdentity(app: FastifyInstance, opts: RegisterIdentityOptions) {
  app.decorateRequest('authUser', null);
  app.addHook('onRequest', async (req) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) req.authUser = (await service.authenticate(opts.db, token)) ?? null;
  });

  const setSession = (reply: FastifyReply, token: string) =>
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      secure: opts.secureCookies,
      sameSite: 'lax', // with no CORS, cross-site POSTs carry no cookie (CSRF protection)
      path: '/',
      maxAge: opts.sessionTtlHours * 3600,
    });

  await app.register(
    (scope) => {
      const r = scope.withTypeProvider<ZodTypeProvider>();

      r.post(
        '/auth/register',
        { schema: { body: RegisterRequest, response: { 201: UserResponse } } },
        async (req, reply) => {
          const { user, sessionToken } = await service.register(opts, req.body);
          return setSession(reply, sessionToken).code(201).send({ user });
        },
      );

      r.post(
        '/auth/login',
        { schema: { body: LoginRequest, response: { 200: UserResponse } } },
        async (req, reply) => {
          const { user, sessionToken } = await service.login(opts, req.body, req.ip);
          return setSession(reply, sessionToken).send({ user });
        },
      );

      // Idempotent by nature: revoking twice, or with no session, is fine.
      r.post('/auth/logout', async (req, reply) => {
        const token = req.cookies[SESSION_COOKIE];
        if (token) await service.logout(opts.db, token);
        return reply.clearCookie(SESSION_COOKIE, { path: '/' }).code(204).send();
      });

      r.get(
        '/me',
        { schema: { response: { 200: UserResponse } }, preHandler: requireUser },
        (req) => ({ user: currentUser(req) }),
      );
    },
    { prefix: '/v1' },
  );
}

export function requireUser(req: FastifyRequest): Promise<void> {
  return req.authUser ? Promise.resolve() : Promise.reject(new UnauthenticatedError());
}

export function requireAdmin(req: FastifyRequest): Promise<void> {
  if (!req.authUser) return Promise.reject(new UnauthenticatedError());
  return req.authUser.role === 'ADMIN' ? Promise.resolve() : Promise.reject(new ForbiddenError());
}

/** The signed-in user. Only valid in routes guarded by requireUser/requireAdmin. */
export function currentUser(req: FastifyRequest): User {
  if (!req.authUser) throw new UnauthenticatedError();
  return req.authUser;
}
