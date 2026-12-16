import type { z } from 'zod';

/** A failed API call, carrying the server's problem+json fields. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** The server says retrying the same request may succeed (timeouts, provider outages, races). */
  get retryable(): boolean {
    return this.status >= 500 || this.status === 0 || this.extra.retryable === true;
  }
}

export function toApiError(status: number, body: unknown): ApiError {
  if (body && typeof body === 'object' && 'code' in body) {
    const { code, detail, title, ...extra } = body as Record<string, unknown>;
    const message =
      typeof detail === 'string' ? detail : typeof title === 'string' ? title : 'Request failed';
    return new ApiError(status, String(code), message, extra);
  }
  return new ApiError(status, 'UNEXPECTED_RESPONSE', `Request failed with status ${status}`);
}

let clockSkewMs = 0;

/**
 * The server's idea of "now". Expiry is decided by the server's clock, so countdowns use it too:
 * the offset is learned from each response's Date header (1 s resolution is enough for display).
 */
export function serverNow(): number {
  return Date.now() + clockSkewMs;
}

export function learnClockSkew(dateHeader: string | null, receivedAt = Date.now()): void {
  const server = dateHeader ? Date.parse(dateHeader) : Number.NaN;
  if (!Number.isNaN(server)) clockSkewMs = server - receivedAt;
}

export interface RequestOptions<S extends z.ZodType> {
  method?: 'GET' | 'POST';
  body?: unknown;
  /** Required by the API for business mutations; keep it stable across retries of one action. */
  idempotencyKey?: string;
  schema?: S;
}

export async function api<S extends z.ZodType>(
  path: string,
  opts: RequestOptions<S> = {},
): Promise<z.infer<S>> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.idempotencyKey) headers['idempotency-key'] = opts.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body === undefined ? null : JSON.stringify(opts.body),
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      'Could not reach the server. Check your connection and try again.',
    );
  }
  learnClockSkew(res.headers.get('date'));
  if (res.status === 204) return undefined as z.infer<S>;
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) throw toApiError(res.status, json);
  return (opts.schema ? opts.schema.parse(json) : json) as z.infer<S>;
}
