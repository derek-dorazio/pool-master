import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { AppShell } from './app-shell';

/*
 * The tab title through the whole shell, with the real navigation: the head is written for every
 * visitor, signed in or not, and follows the page when someone signs out.
 */
const BUILT_TITLE = 'Built page title';
document.title = BUILT_TITLE;

const { authState, listLeaguesMock } = vi.hoisted(() => ({
  authState: {
    isAuthenticated: false,
    isLoading: false,
    isRootAdmin: false,
    user: null as { id: string; firstName: string; lastName: string } | null,
    clearSession: () => Promise.resolve(),
  },
  listLeaguesMock: vi.fn(),
}));

bindApiMocks({ listLeagues: listLeaguesMock });

vi.mock('@/features/auth/auth-context', () => ({ useAuth: () => authState }));

vi.mock('@/features/account/account-menu', () => ({
  AccountMenu: ({ onLogout }: { onLogout: () => Promise<void> }) => (
    <button data-testid="mock-sign-out" onClick={() => void onLogout()} type="button">Sign out</button>
  ),
}));

vi.mock('@/features/app-shell/league-selector', () => ({ LeagueSelector: () => null }));

function showAppAt(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppShell />} path="/">
            <Route element={<div data-testid="landing">Landing</div>} index />
            <Route element={<Link data-testid="to-landing" to="/">Landing</Link>} path="*" />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('the tab title, through the app shell', () => {
  afterEach(() => {
    authState.isAuthenticated = false;
    authState.user = null;
    authState.clearSession = () => Promise.resolve();
    listLeaguesMock.mockReset();
  });

  it('titles a signed-out visitor\'s page by its name', async () => {
    showAppAt('/plans');

    await vi.waitFor(() => expect(document.title).toBe('Plans · Primetime Commissioner'));
  });

  it('writes How to Play\'s description for a signed-out visitor', async () => {
    showAppAt('/how-to-play');

    await vi.waitFor(() => expect(document.head.innerHTML).toContain('<meta name="description" content="How every contest type works.">'));
    expect(document.title).toBe('How to Play · Primetime Commissioner');
  });

  it('gives the landing page its own title back after someone signs out from another page', async () => {
    authState.isAuthenticated = true;
    authState.user = { id: 'user-1', firstName: 'Sam', lastName: 'Rivera' };
    authState.clearSession = () => {
      authState.isAuthenticated = false;
      authState.user = null;
      return Promise.resolve();
    };
    listLeaguesMock.mockResolvedValue({ data: { leagues: [], memberships: [], commissionerLeagueIds: [], offeredLeagueIds: [], runningLeagueIds: [], runsOnlyInactiveLeagues: false } });

    showAppAt('/welcome');
    await vi.waitFor(() => expect(document.title).toBe('Your leagues · Primetime Commissioner'));

    fireEvent.click(await screen.findByTestId('mock-sign-out'));
    fireEvent.click(await screen.findByTestId('to-landing'));

    expect(await screen.findByTestId('landing')).toBeVisible();
    await vi.waitFor(() => expect(document.title).toBe(BUILT_TITLE));
  });
});
