import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import { AppError, translatePgError } from '../errors.js';

/** RFC 9457 problem details, plus our stable `code` and the request id for support. */
export interface Problem {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  requestId: string;
  [extension: string]: unknown;
}

interface ProblemInput {
  title: string;
  status: number;
  code: string;
  detail?: string;
  [extension: string]: unknown;
}

function send(reply: FastifyReply, req: FastifyRequest, p: ProblemInput) {
  const problem: Problem = {
    type: `urn:railway:problem:${p.code.toLowerCase()}`,
    requestId: req.id,
    ...p,
  };
  return reply.code(p.status).type('application/problem+json').send(problem);
}

const TITLES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  413: 'Payload Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Content',
  429: 'Too Many Requests',
};

export function registerProblemHandlers(app: FastifyInstance): void {
  app.setNotFoundHandler((req, reply) =>
    send(reply, req, {
      title: 'Not Found',
      status: 404,
      code: 'ROUTE_NOT_FOUND',
      detail: `${req.method} ${req.url}`,
    }),
  );

  app.setErrorHandler((rawError: FastifyError, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(rawError)) {
      return send(reply, req, {
        title: 'Bad Request',
        status: 400,
        code: 'VALIDATION_FAILED',
        detail: 'Request validation failed',
        issues: rawError.validation.map((v) => ({
          path: `${rawError.validationContext ?? 'request'}${v.instancePath}`,
          message: v.message,
        })),
      });
    }

    const error = translatePgError(rawError);
    if (error instanceof AppError) {
      if (error.httpStatus >= 500) req.log.error({ err: error }, error.message);
      const retryAfter = error.details.retryAfterSeconds;
      if (typeof retryAfter === 'number') void reply.header('retry-after', String(retryAfter));
      // Reserved problem fields always win over error details of the same name.
      return send(reply, req, {
        ...error.details,
        title: TITLES[error.httpStatus] ?? 'Error',
        status: error.httpStatus,
        code: error.code,
        detail: error.message,
      });
    }

    // Fastify's own client errors (malformed JSON, body too large, wrong content type, …).
    const status = rawError.statusCode;
    if (status !== undefined && status >= 400 && status < 500) {
      return send(reply, req, {
        title: TITLES[status] ?? 'Bad Request',
        status,
        code: rawError.code,
        detail: rawError.message,
      });
    }

    // Unknown: log everything, reveal nothing.
    req.log.error({ err: rawError }, 'unhandled error');
    return send(reply, req, {
      title: 'Internal Server Error',
      status: 500,
      code: 'INTERNAL_ERROR',
    });
  });
}
