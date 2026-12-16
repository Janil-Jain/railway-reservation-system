/**
 * Domain and application errors. Each has a stable machine-readable `code` that clients may rely on;
 * the HTTP error handler renders them as RFC 9457 problem+json.
 */
export class AppError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly httpStatus: number,
    readonly details: Readonly<Record<string, unknown>> = {},
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class NotFoundError extends AppError {
  constructor(resource: string, details: Record<string, unknown> = {}) {
    super('NOT_FOUND', `${resource} not found`, 404, details);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super('VALIDATION_FAILED', message, 400, details);
  }
}

/** The request conflicts with current state (e.g. invalid state transition). Not retryable as-is. */
export class ConflictError extends AppError {
  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(code, message, 409, details);
  }
}

/** Lost a race (lock timeout, deadlock, serialization failure). Safe to retry. */
export class ConcurrencyConflictError extends AppError {
  constructor(message = 'Concurrent update; please retry', options?: ErrorOptions) {
    super('CONCURRENCY_CONFLICT', message, 409, { retryable: true }, options);
  }
}

export class UnauthenticatedError extends AppError {
  constructor() {
    super('UNAUTHENTICATED', 'Sign in to continue', 401);
  }
}

export class ForbiddenError extends AppError {
  constructor() {
    super('FORBIDDEN', 'You do not have permission to do this', 403);
  }
}

export class IdempotencyKeyRequiredError extends AppError {
  constructor() {
    super('IDEMPOTENCY_KEY_REQUIRED', 'An Idempotency-Key header (UUID) is required', 400);
  }
}

export class IdempotencyKeyReusedError extends AppError {
  constructor() {
    super(
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was already used with a different request',
      422,
    );
  }
}

export class RequestInProgressError extends AppError {
  constructor() {
    super(
      'REQUEST_IN_PROGRESS',
      'A request with this Idempotency-Key is still being processed',
      409,
      {
        retryable: true,
      },
    );
  }
}

// ───────────── Postgres error translation ─────────────

export interface PgError {
  code: string;
  constraint?: string;
}

export function isPgError(err: unknown): err is PgError & Error {
  const code = (err as { code?: unknown } | null)?.code;
  return err instanceof Error && typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code);
}

export const PG = {
  uniqueViolation: '23505',
  foreignKeyViolation: '23503',
  checkViolation: '23514',
  exclusionViolation: '23P01',
  serializationFailure: '40001',
  deadlockDetected: '40P01',
  lockNotAvailable: '55P03',
  queryCanceled: '57014',
} as const;

const RETRYABLE: ReadonlySet<string> = new Set([
  PG.serializationFailure,
  PG.deadlockDetected,
  PG.lockNotAvailable,
  PG.queryCanceled,
]);

/** True for errors caused by losing a race; the operation may succeed if retried. */
export function isRetryablePgError(err: unknown): boolean {
  return isPgError(err) && RETRYABLE.has(err.code);
}

/**
 * Translates a Postgres error into a domain error. `byConstraint` maps constraint names to the
 * domain error they mean, so repositories turn e.g. the seat exclusion constraint into
 * SeatsUnavailable. Unknown errors are returned unchanged.
 */
export function translatePgError(
  err: unknown,
  byConstraint: Readonly<Record<string, () => AppError>> = {},
): unknown {
  if (!isPgError(err)) return err;
  const mapped = err.constraint ? byConstraint[err.constraint] : undefined;
  if (mapped) {
    const domainError = mapped();
    domainError.cause = err;
    return domainError;
  }
  if (RETRYABLE.has(err.code)) return new ConcurrencyConflictError(undefined, { cause: err });
  return err;
}
