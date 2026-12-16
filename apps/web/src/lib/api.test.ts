import { describe, expect, it } from 'vitest';
import { learnClockSkew, serverNow, toApiError } from './api.js';

describe('toApiError', () => {
  it('keeps the problem code, detail and extension fields', () => {
    const err = toApiError(409, {
      type: 'urn:railway:problem:seats_unavailable',
      title: 'Conflict',
      status: 409,
      code: 'SEATS_UNAVAILABLE',
      detail: 'Not enough seats',
      available: 2,
    });
    expect(err).toMatchObject({
      status: 409,
      code: 'SEATS_UNAVAILABLE',
      message: 'Not enough seats',
    });
    expect(err.extra.available).toBe(2);
    expect(err.retryable).toBe(false);
  });

  it('marks server errors and explicit retryable problems as retryable', () => {
    expect(
      toApiError(503, { code: 'PAYMENT_PROVIDER_UNAVAILABLE', retryable: true }).retryable,
    ).toBe(true);
    expect(toApiError(409, { code: 'REQUEST_IN_PROGRESS', retryable: true }).retryable).toBe(true);
    expect(toApiError(500, null).code).toBe('UNEXPECTED_RESPONSE');
  });
});

describe('serverNow', () => {
  it('follows the server clock learned from the Date header', () => {
    const local = Date.parse('2027-01-10T10:00:00Z');
    learnClockSkew('Sun, 10 Jan 2027 10:02:00 GMT', local);
    expect(serverNow() - Date.now()).toBe(120_000);
    learnClockSkew('garbage');
    expect(serverNow() - Date.now()).toBe(120_000); // unchanged on a bad header
    learnClockSkew(new Date().toUTCString());
  });
});
