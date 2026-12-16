import { describe, expect, it } from 'vitest';
import { LoginRequest, RegisterRequest } from './identity.js';

describe('identity contracts', () => {
  it('normalizes email before validating', () => {
    const parsed = RegisterRequest.parse({
      email: '  Asha@Example.COM ',
      password: 'long enough pw',
      fullName: ' Asha ',
    });
    expect(parsed).toEqual({
      email: 'asha@example.com',
      password: 'long enough pw',
      fullName: 'Asha',
    });
  });

  it('applies the password policy only on registration', () => {
    expect(
      RegisterRequest.safeParse({ email: 'a@b.co', password: 'short', fullName: 'A' }).success,
    ).toBe(false);
    expect(LoginRequest.safeParse({ email: 'a@b.co', password: 'short' }).success).toBe(true);
  });
});
