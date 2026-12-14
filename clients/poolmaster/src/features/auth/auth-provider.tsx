import { type ReactNode, useEffect, useMemo, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { logoutUser } from '@/lib/api';
import { useAppliedColorScheme } from '@/lib/color-scheme';
import { getLogger } from '@/lib/logger';
import { DisplayPreferencesContext, displayPreferencesOf } from '@/features/shared/ui';
import { clearAuthSession, setAuthSessionUser } from './auth-session-cache';
import { useAuthMeQuery, useAuthRefreshQuery } from './use-auth-session-queries';
import { AuthContext, type AuthContextValue } from './auth-context';
import { forgetSignedInUserId, rememberSignedInUserId } from './signed-in-user';

export function AuthProvider({ children }: { children: ReactNode }) {
  // One logger for the provider's life, so the session effect below depends on it without re-running.
  const logger = useMemo(() => getLogger().child({
    feature: 'auth-provider',
  }), []);
  const queryClient = useQueryClient();
  // The refresh-guard ref intentionally only resets in the refresh-success
  // path (after a /auth/refresh attempt that recovers a valid session). It is
  // not reset on me-query data updates or error-to-null transitions, because
  // that would let a flapping /auth/me endpoint repeatedly fire /auth/refresh
  // and clear the local session each time refresh fails. See pool-master-dxd.12.
  const attemptedRefreshRef = useRef(false);

  const meQuery = useAuthMeQuery(logger);
  const refreshQuery = useAuthRefreshQuery(logger);

  useEffect(() => {
    if (!meQuery.data) {
      return;
    }

    rememberSignedInUserId(meQuery.data.id);
    logger.info(
      {
        action: 'auth.me.succeeded',
        data: {
          userId: meQuery.data.id,
          isRootAdmin: meQuery.data.isRootAdmin,
        },
      },
      'Hydrated authenticated user session',
    );
  }, [meQuery.data, logger]);

  // Keyed on the lookup's error and the two refetch functions, never the whole queries: those
  // change on every query state change and would re-run the session refresh
  // (rules/react-ui-rules.md §5 Server Data Form-State Hazard).
  const { error: meError, refetch: refetchMe } = meQuery;
  const { refetch: refetchRefresh } = refreshQuery;
  useEffect(() => {
    if (!meError) {
      return;
    }
    if (attemptedRefreshRef.current) {
      return;
    }

    attemptedRefreshRef.current = true;
    let cancelled = false;
    const isCancelled = () => cancelled;

    logger.warn(
      {
        action: 'auth.me.failed',
        err: meError,
      },
      'Current auth user lookup failed; attempting refresh',
    );

    void refetchRefresh()
      .then(async (result) => {
        if (cancelled) {
          return;
        }

        if (!result.data) {
          logger.warn(
            {
              action: 'auth.refresh.missingSession',
            },
            'Refresh did not return session data',
          );
          clearAuthSession(queryClient);
          return;
        }

        const meResult = await refetchMe();
        // Read through a function: the cleanup can set the flag during the await above,
        // which narrowing on the variable cannot see.
        if (isCancelled()) {
          return;
        }

        if (!meResult.data) {
          logger.warn(
            { action: 'auth.refresh.refetchMissingUser' },
            'Refresh succeeded but current user reload returned no user',
          );
          clearAuthSession(queryClient);
          return;
        }

        const refreshedUser = setAuthSessionUser(queryClient, meResult.data);

        attemptedRefreshRef.current = false;
        logger.info(
          {
            action: 'auth.refresh.succeeded',
            data: {
              userId: refreshedUser.id,
            },
          },
          'Recovered authenticated session from refresh',
        );
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          logger.warn(
            {
              action: 'auth.refresh.failed',
              err: error,
            },
            'Refresh failed; clearing auth session',
          );
          clearAuthSession(queryClient);
        }
      });

    return () => {
      cancelled = true;
    };
    // Keyed on meError, the two refetch functions and queryClient on purpose:
    // depending on the whole queries would re-run the session refresh on every query
    // state change (rules/react-ui-rules.md §5 Server Data Form-State Hazard).
  }, [logger, meError, refetchMe, queryClient, refetchRefresh]);

  const user = meQuery.data ?? null;
  // Keyed on the three fields, so a refetch that changes nothing else re-renders no date.
  const timezone = user?.timezone;
  const locale = user?.locale;
  const timeFormat = user?.timeFormat;
  const displayPreferences = useMemo(
    () => displayPreferencesOf({ timezone, locale, timeFormat }),
    [timezone, locale, timeFormat],
  );

  const isLoading = meQuery.isLoading || refreshQuery.isFetching;
  useAppliedColorScheme(
    isLoading ? { kind: 'pending' } : user ? { kind: 'member', choice: user.colorScheme ?? null } : { kind: 'signedOut' },
  );

  const value: AuthContextValue = {
    isAuthenticated: Boolean(user),
    isLoading,
    isRootAdmin: user?.isRootAdmin ?? false,
    user,
    clearSession: async () => {
      logger.debug(
        {
          action: 'auth.logout.started',
          data: {
            userId: user?.id ?? null,
          },
        },
        'Clearing authenticated session',
      );

      const logoutResponse = await logoutUser().catch((error: unknown) => {
        logger.warn(
          {
            action: 'auth.logout.failed',
            err: error,
          },
          'Logout request failed; clearing local session anyway',
        );
        return null;
      });
      if (logoutResponse?.error) {
        logger.warn(
          {
            action: 'auth.logout.failed',
            err: logoutResponse.error,
          },
          'Logout request failed; clearing local session anyway',
        );
      }
      clearAuthSession(queryClient);
      forgetSignedInUserId();
      logger.info(
        {
          action: 'auth.logout.completed',
          data: {
            userId: user?.id ?? null,
          },
        },
        'Cleared authenticated session',
      );
    },
  };

  return (
    <AuthContext.Provider value={value}>
      <DisplayPreferencesContext.Provider value={displayPreferences}>{children}</DisplayPreferencesContext.Provider>
    </AuthContext.Provider>
  );
}
