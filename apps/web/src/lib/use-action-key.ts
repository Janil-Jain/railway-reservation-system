import { useCallback, useRef } from 'react';
import { ApiError } from './api.js';

/**
 * One Idempotency-Key per user action. The same key is reused while the action is retried after
 * a network or server failure (so a lost response never books twice) and dropped once the action
 * succeeds or the server gives a definite answer.
 */
export function useActionKey() {
  const key = useRef<string | null>(null);
  const current = useCallback(() => (key.current ??= crypto.randomUUID()), []);
  const settle = useCallback((error?: unknown) => {
    if (!(error instanceof ApiError && error.retryable)) key.current = null;
  }, []);
  return { current, settle };
}
