import { useQuery } from '@tanstack/react-query';
import { AUTH_LIFECYCLE, getUserOptions, refreshToken } from '@/lib/api';
import type { PoolmasterLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { AUTH_ME_READ, type AuthSessionEntry } from './auth-session-cache';

/**
 * The signed-in user, read once per session: what the auth provider holds. `GET /users/me`
 * (#202): reading a user is one operation whose subject is a parameter, and `me` resolves to the
 * authenticated caller. The entry holds null once the session is cleared, so no one is signed in.
 */
export function useAuthMeQuery() {
  return useQuery({
    ...getUserOptions(AUTH_ME_READ),
    select: (answer: AuthSessionEntry) => answer?.user ?? null,
    retry: false,
  });
}

/**
 * The session refresh, `POST /auth/refresh`: a write the provider runs once when the user read
 * fails. It names no read; the provider reads the user again itself once the session is back.
 */
export function useAuthRefreshMutation(logger: PoolmasterLogger) {
  return useInvalidatingMutation({
    mutationFn: async () => {
      logger.debug({ action: 'auth.refresh.started' }, 'Refreshing auth session');
      const response = await refreshToken({ meta: AUTH_LIFECYCLE });
      return response.data;
    },
    invalidates: [],
  });
}
