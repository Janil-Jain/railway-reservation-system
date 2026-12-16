import { UserResponse, type LoginRequest, type RegisterRequest, type User } from '@railway/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api.js';

export const meKey = ['me'] as const;

/** The signed-in user, or null. */
export function useMe() {
  return useQuery({
    queryKey: meKey,
    queryFn: async (): Promise<User | null> => {
      try {
        return (await api('/v1/me', { schema: UserResponse })).user;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
    staleTime: 60_000,
  });
}

export function useSignIn(mode: 'login' | 'register') {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: LoginRequest | RegisterRequest) =>
      api(`/v1/auth/${mode}`, { method: 'POST', body, schema: UserResponse }),
    onSuccess: (res) => {
      qc.setQueryData(meKey, res.user);
    },
  });
}

export function useSignOut() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api('/v1/auth/logout', { method: 'POST' }),
    onSuccess: () => {
      qc.clear();
      qc.setQueryData(meKey, null);
    },
  });
}
