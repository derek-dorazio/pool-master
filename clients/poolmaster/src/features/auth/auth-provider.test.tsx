import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { ApiUnexpectedAnswerError } from '@/lib/errors';
import { AuthProvider } from './auth-provider';
import { useAuth } from './auth-context';
import { setAuthSessionUser, type AuthSessionUser, type AuthSessionEntry, AUTH_ME_READ } from './auth-session-cache';
import { getUserQueryKey } from '@/lib/api';

const {
  getCurrentUserMock,
  logoutUserMock,
  mockLogger,
  refreshTokenMock,
} = vi.hoisted(() => {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn(),
  };

  logger.child.mockImplementation(() => logger);

  return {
    getCurrentUserMock: vi.fn(),
    logoutUserMock: vi.fn(),
    mockLogger: logger,
    refreshTokenMock: vi.fn(),
  };
});

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

bindApiMocks({
  getUser: getCurrentUserMock,
  logoutUser: logoutUserMock,
  refreshToken: refreshTokenMock,
});

function buildUser(overrides?: Partial<AuthSessionUser>): AuthSessionUser {
  return {
    ...createUserBase(),
    ...overrides,
  };
}

function createUserBase(): AuthSessionUser {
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
  };
}

function AuthProbe() {
  const auth = useAuth();

  return (
    <div>
      <div data-testid="auth-state">{auth.user?.id ?? 'guest'}</div>
      <button
        data-testid="auth-clear-session"
        onClick={() => {
          void auth.clearSession();
        }}
        type="button"
      >
        Clear session
      </button>
    </div>
  );
}

function renderAuthProvider(options?: { user?: AuthSessionUser }) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  if (options?.user) {
    setAuthSessionUser(queryClient, options.user);
  }

  const utils = render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>
    </QueryClientProvider>,
  );

  return { ...utils, queryClient };
}

const SIGNED_IN_USER_COOKIE = 'poolmaster_signed_in_user';

function readSignedInUserCookie() {
  const match = document.cookie.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${SIGNED_IN_USER_COOKIE}=`));
  return match ? match.slice(SIGNED_IN_USER_COOKIE.length + 1) || null : null;
}

describe('AuthProvider', () => {
  afterEach(() => {
    document.cookie = `${SIGNED_IN_USER_COOKIE}=; Path=/; Max-Age=0`;
    getCurrentUserMock.mockReset();
    logoutUserMock.mockReset();
    refreshTokenMock.mockReset();
    mockLogger.debug.mockReset();
    mockLogger.info.mockReset();
    mockLogger.warn.mockReset();
    mockLogger.error.mockReset();
    mockLogger.fatal.mockReset();
    mockLogger.child.mockClear();
  });

  it('pool-master-rop.78.11 hydrates auth from the current-user query cache', async () => {
    getCurrentUserMock.mockResolvedValue({
      data: {
        user: buildUser(),
      },
    });

    const { queryClient } = renderAuthProvider();

    await screen.findByText('user-1');

    expect(queryClient.getQueryData<AuthSessionEntry>(getUserQueryKey(AUTH_ME_READ))?.user.id).toBe('user-1');
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.objectContaining<Record<string, unknown>>({
        action: 'auth.me.succeeded',
        data: expect.objectContaining({
          userId: 'user-1',
        }),
      }),
      expect.any(String),
    );
  });

  it('pool-master-rop.78.11 recovers the query-cached session through refresh', async () => {
    getCurrentUserMock
      .mockRejectedValueOnce(new Error('Unauthorized'))
      .mockResolvedValueOnce({
        data: {
          user: buildUser({ id: 'user-2' }),
        },
      });
    refreshTokenMock.mockResolvedValue({
      data: {
        accessToken: 'access-2',
        refreshToken: 'refresh-2',
        csrfToken: 'csrf-2',
      },
    });

    const { queryClient } = renderAuthProvider();

    await screen.findByText('user-2');

    // #206 — the recovered user is the evidence of recovery; there is no session id
    // in any response body any more.
    expect(queryClient.getQueryData<AuthSessionEntry>(getUserQueryKey(AUTH_ME_READ))?.user.id).toBe('user-2');
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.objectContaining<Record<string, unknown>>({
        action: 'auth.refresh.succeeded',
        data: expect.objectContaining({
          userId: 'user-2',
        }),
      }),
      expect.any(String),
    );
  });

  it('pool-master-rop.78.11 clears query-cached auth when refresh answers with no session', async () => {
    getCurrentUserMock.mockRejectedValue(new Error('Unauthorized'));
    refreshTokenMock.mockRejectedValue(new ApiUnexpectedAnswerError(200));

    const { queryClient } = renderAuthProvider({ user: buildUser() });

    await waitFor(() => expect(screen.getByTestId('auth-state')).toHaveTextContent('guest'));

    expect(queryClient.getQueryData(getUserQueryKey(AUTH_ME_READ))).toBeNull();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'auth.refresh.failed',
      }),
      expect.any(String),
    );
  });

  // pool-master-dxd.12 — Auth refresh guard re-arms whenever meQuery.error
  // transitions, allowing repeated refresh attempts. The guard must stay armed
  // across me-query flaps that do NOT pass through a successful
  // refresh+refetch recovery — otherwise a flaky /auth/me endpoint will
  // repeatedly fire /auth/refresh and clear the user's local session each time
  // refresh fails.
  it('does not re-fire refresh on a me-query flap once the initial refresh attempt has resolved', async () => {
    getCurrentUserMock
      .mockRejectedValueOnce(new Error('Unauthorized'))
      .mockResolvedValueOnce({
        data: {
          user: buildUser(),
        },
      })
      .mockRejectedValueOnce(new Error('Unauthorized'));
    refreshTokenMock.mockRejectedValue(new ApiUnexpectedAnswerError(200));

    const { queryClient } = renderAuthProvider();

    // Step 1: initial me failure → first refresh attempt (answers with no
    // session, which the client throws → clearSessionState).
    await waitFor(() => {
      expect(refreshTokenMock).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(queryClient.getQueryData(getUserQueryKey(AUTH_ME_READ))).toBeNull();
    });

    // Step 2: external invalidation that succeeds. This is the "recovery
    // without refresh" the bug used to re-arm on. The guard must absorb it.
    await queryClient.invalidateQueries({ queryKey: getUserQueryKey(AUTH_ME_READ) });
    await waitFor(() => {
      expect(queryClient.getQueryData<AuthSessionEntry>(getUserQueryKey(AUTH_ME_READ))?.user.id).toBe('user-1');
    });

    // Step 3: external invalidation that fails. With the broken guard this
    // triggers a second refresh attempt. With the fix the guard stays armed.
    await queryClient.invalidateQueries({ queryKey: getUserQueryKey(AUTH_ME_READ) });

    // Allow any pending effects to flush before asserting the count.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(refreshTokenMock).toHaveBeenCalledTimes(1);
  });

  it('remembers which account is signed in, and forgets it on sign-out', async () => {
    getCurrentUserMock.mockResolvedValue({
      data: {
        user: buildUser({ id: 'user-7' }),
      },
    });
    logoutUserMock.mockResolvedValue({ data: undefined });

    renderAuthProvider();

    await screen.findByText('user-7');
    await waitFor(() => expect(readSignedInUserCookie()).toBe('user-7'));

    fireEvent.click(screen.getByTestId('auth-clear-session'));

    await waitFor(() => expect(screen.getByTestId('auth-state')).toHaveTextContent('guest'));
    expect(readSignedInUserCookie()).toBeNull();
  });

  it('keeps the remembered account when the session lapses rather than being signed out', async () => {
    document.cookie = `${SIGNED_IN_USER_COOKIE}=user-7; Path=/`;
    getCurrentUserMock.mockRejectedValue(new Error('Unauthorized'));
    refreshTokenMock.mockResolvedValue({ data: undefined });

    renderAuthProvider();

    await waitFor(() => expect(refreshTokenMock).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('auth-state')).toHaveTextContent('guest'));
    expect(readSignedInUserCookie()).toBe('user-7');
  });

  it('clears local state even when the logout request fails', async () => {
    getCurrentUserMock.mockResolvedValue({
      data: {
        user: buildUser(),
      },
    });
    logoutUserMock.mockRejectedValue(new Error('Network failure'));

    const { queryClient } = renderAuthProvider();

    await screen.findByText('user-1');
    fireEvent.click(screen.getByTestId('auth-clear-session'));

    await waitFor(() => expect(screen.getByTestId('auth-state')).toHaveTextContent('guest'));

    expect(queryClient.getQueryData(getUserQueryKey(AUTH_ME_READ))).toBeNull();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'auth.logout.failed',
      }),
      expect.any(String),
    );
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'auth.logout.completed',
      }),
      expect.any(String),
    );
  });

  it('pool-master-rop.4 clears local state and logs the coded refusal when logout is refused', async () => {
    getCurrentUserMock.mockResolvedValue({
      data: {
        user: buildUser(),
      },
    });
    logoutUserMock.mockResolvedValue({
      error: {
        error: {
          code: 'AUTH_LOGOUT_FAILED',
          kind: 'INVALID_REQUEST', message: 'Logout failed',
        },
      },
    });

    const { queryClient } = renderAuthProvider();

    await screen.findByText('user-1');
    fireEvent.click(screen.getByTestId('auth-clear-session'));

    await waitFor(() => expect(screen.getByTestId('auth-state')).toHaveTextContent('guest'));

    expect(queryClient.getQueryData(getUserQueryKey(AUTH_ME_READ))).toBeNull();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining<Record<string, unknown>>({
        action: 'auth.logout.failed',
        err: expect.objectContaining({ name: 'ApiError', code: 'AUTH_LOGOUT_FAILED' }),
      }),
      expect.any(String),
    );
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'auth.logout.completed',
      }),
      expect.any(String),
    );
  });

  it('refuses to hand out auth state outside the provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(() => render(<AuthProbe />)).toThrow('useAuth must be used inside AuthProvider.');
  });
});
