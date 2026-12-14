import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { AuthProvider } from './auth-provider';
import { useAuth } from './auth-context';
import { AUTH_ME_READ } from './auth-session-cache';
import { getUserQueryKey } from '@/lib/api';

const { getCurrentUserMock, mockLogger, refreshTokenMock } = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockImplementation(() => logger);
  return { getCurrentUserMock: vi.fn(), mockLogger: logger, refreshTokenMock: vi.fn() };
});

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

bindApiMocks({ getUser: getCurrentUserMock, refreshToken: refreshTokenMock });

function AuthProbe() {
  const auth = useAuth();
  return <div data-testid="auth-state">{auth.user?.id ?? 'guest'}</div>;
}

describe('AuthProvider session refresh', () => {
  it('signs the visitor out when refresh succeeds but reading the current user again still fails', async () => {
    getCurrentUserMock.mockRejectedValue(new Error('Unauthorized'));
    refreshTokenMock.mockResolvedValue({
      data: { accessToken: 'access-2', refreshToken: 'refresh-2', csrfToken: 'csrf-2' },
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <AuthProbe />
        </AuthProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.refresh.refetchMissingUser' }),
      expect.any(String),
    ));
    expect(refreshTokenMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('auth-state')).toHaveTextContent('guest');
    expect(queryClient.getQueryData(getUserQueryKey(AUTH_ME_READ))).toBeNull();
  });
});
