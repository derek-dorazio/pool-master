import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { clearAuthSession, setAuthSessionUser, type AuthSessionUser, type AuthSessionEntry, AUTH_ME_READ } from './auth-session-cache';
import { getUserQueryKey } from '@/lib/api';

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
}

function buildUser(overrides?: Partial<AuthSessionUser>): AuthSessionUser {
  return {
    id: 'user-1',
    username: 'derek',
    email: 'derek@example.com',
    firstName: 'Derek',
    lastName: 'Dorazio',
    status: 'ACTIVE',
    name: 'Derek Dorazio',
    isRootAdmin: false,
    accountLimit: null,
    canInactivate: true,
    canReactivate: false,
    canDelete: false,
    displayTimeZone: 'America/New_York',
    displayLocale: 'en-US',
    createdAt: '2026-04-22T00:00:00.000Z',
    ...overrides,
  };
}

describe('pool-master-rop.78.11 auth session cache', () => {
  // #206 — this used to assert that a `sessionId` absent from an account response was
  // preserved from the previously cached user. No response carries a session id now, so
  // the behaviour under test is the plain replacement that remains.
  it('pool-master-rop.78.11 caches the user an account update returns', () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(getUserQueryKey(AUTH_ME_READ), { user: buildUser() });

    const updatedUser = setAuthSessionUser(queryClient, buildUser({ firstName: 'Dee' }));

    expect(updatedUser.firstName).toBe('Dee');
    expect(queryClient.getQueryData<AuthSessionEntry>(getUserQueryKey(AUTH_ME_READ))?.user).toMatchObject({
      id: 'user-1',
      firstName: 'Dee',
    });
  });

  it('pool-master-rop.78.11 clears auth server-state without a Zustand mirror', () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(getUserQueryKey(AUTH_ME_READ), { user: buildUser() });

    clearAuthSession(queryClient);

    expect(queryClient.getQueryData(getUserQueryKey(AUTH_ME_READ))).toBeNull();
  });
});
