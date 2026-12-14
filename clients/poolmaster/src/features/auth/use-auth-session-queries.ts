import { useQuery } from '@tanstack/react-query';
import { getUser, refreshToken } from '@/lib/api';
import type { PoolmasterLogger } from '@/lib/logger';
import { AUTH_ME_QUERY_KEY, AUTH_REFRESH_QUERY_KEY, type AuthSessionData } from './auth-session-cache';

/** The signed-in user, read once per session: what the auth provider holds. */
export function useAuthMeQuery(logger: PoolmasterLogger) {
  return useQuery<AuthSessionData>({
    queryKey: AUTH_ME_QUERY_KEY,
    queryFn: async () => {
      logger.debug(
        {
          action: 'auth.me.started',
        },
        'Loading current auth user',
      );

      // #202 — `GET /users/me`. Reading a user is one operation whose subject is a
      // parameter; `me` resolves to the authenticated caller. There is no `/auth/me`.
      const response = await getUser({ path: { userId: 'me' } });
      if (!response.data?.user) {
        throw new Error('Current user profile is missing from the auth response.');
      }
      return response.data.user;
    },
    retry: false,
  });
}

/** The session refresh, run only when the provider asks for it (it is never enabled on its own). */
export function useAuthRefreshQuery(logger: PoolmasterLogger) {
  return useQuery({
    queryKey: AUTH_REFRESH_QUERY_KEY,
    queryFn: async () => {
      logger.debug(
        {
          action: 'auth.refresh.started',
        },
        'Refreshing auth session',
      );

      const response = await refreshToken();
      return response.data ?? null;
    },
    enabled: false,
    retry: false,
  });
}
