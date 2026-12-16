import { describe, expect, it } from 'vitest';
import {
  AppError,
  ConcurrencyConflictError,
  ConflictError,
  isRetryablePgError,
  translatePgError,
} from './errors.js';

const pgError = (code: string, constraint?: string) =>
  Object.assign(new Error(`pg ${code}`), { code, ...(constraint ? { constraint } : {}) });

describe('translatePgError', () => {
  it('maps a named constraint to its domain error and keeps the cause', () => {
    const original = pgError('23P01', 'seat_allocations_no_overlap');
    const result = translatePgError(original, {
      seat_allocations_no_overlap: () => new ConflictError('SEATS_UNAVAILABLE', 'No seats'),
    });
    expect(result).toBeInstanceOf(AppError);
    expect((result as AppError).code).toBe('SEATS_UNAVAILABLE');
    expect((result as AppError).cause).toBe(original);
  });

  it.each(['40001', '40P01', '55P03', '57014'])(
    'turns race error %s into a retryable conflict',
    (code) => {
      expect(isRetryablePgError(pgError(code))).toBe(true);
      expect(translatePgError(pgError(code))).toBeInstanceOf(ConcurrencyConflictError);
    },
  );

  it('returns unknown and non-Postgres errors unchanged', () => {
    const unique = pgError('23505', 'other_constraint');
    const plain = new Error('boom');
    expect(translatePgError(unique)).toBe(unique);
    expect(translatePgError(plain)).toBe(plain);
  });
});
