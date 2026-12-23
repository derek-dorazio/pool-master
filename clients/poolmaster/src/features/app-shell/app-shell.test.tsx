import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PRODUCT_NAME } from '@poolmaster/contract';
import { bindApiMocks } from '@/test/msw-api';
import { AppShell } from './app-shell';

/** The shell's own source text (Vite's `?raw`), which the address test below reads. */
const appShellSource = Object.values(import.meta.glob<string>('./app-shell.tsx', { query: '?raw', import: 'default', eager: true }))[0] ?? '';

const {
  listLeaguesMock,
  authState,
  clearSessionMock,
  mockLogger,
} = vi.hoisted(() => {
  const clearSessionMock = vi.fn();
  const signedIn = {
    id: 'user-1',
    firstName: 'Derek',
    lastName: 'Dorazio',
  };
  // The session's user is null when no one is on record, as the auth context gives it.
  const authState: {
    isAuthenticated: boolean;
    isLoading: boolean;
    isRootAdmin: boolean;
    user: typeof signedIn | null;
    clearSession: typeof clearSessionMock;
  } = {
    isAuthenticated: true,
    isLoading: false,
    isRootAdmin: false,
    user: signedIn,
    clearSession: clearSessionMock,
  };
  const mockLogger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn(),
  };
  mockLogger.child.mockReturnValue(mockLogger);

  return {
    listLeaguesMock: vi.fn(),
    authState,
    clearSessionMock,
    mockLogger,
  };
});

bindApiMocks({
  listLeagues: listLeaguesMock,
});

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => authState,
}));

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

vi.mock('@/features/account/account-menu', () => ({
  AccountMenu: ({
    onLogout,
    userName,
    isRootAdmin,
  }: {
    onLogout: () => Promise<void>;
    userName: string;
    isRootAdmin?: boolean;
  }) => (
    <>
      <div data-testid="mock-account-menu-is-root-admin">{isRootAdmin ? 'true' : 'false'}</div>
      <button data-testid="mock-account-menu-logout" onClick={() => void onLogout()} type="button">
        Logout {userName}
      </button>
    </>
  ),
}));

vi.mock('@/features/app-shell/league-selector', () => ({
  LeagueSelector: ({
    onCreateLeague,
    onJoinLeague,
    onNavigate,
  }: {
    onCreateLeague: () => void;
    onJoinLeague: () => void;
    onNavigate: (path: string) => void;
  }) => (
    <div>
      <button data-testid="mock-league-selector-create" onClick={onCreateLeague} type="button">
        Create league
      </button>
      <button data-testid="mock-league-selector-join" onClick={onJoinLeague} type="button">
        Join another league
      </button>
      <button
        data-testid="mock-league-selector-navigate"
        onClick={() => onNavigate('/league/LEAGUE1')}
        type="button"
      >
        Navigate league
      </button>
    </div>
  ),
}));

// The league menu has its own tests; here it only matters where the shell shows it.
vi.mock('@/features/leagues/league-menu-bar', () => ({
  LeagueMenuBar: ({ leagueCode }: { leagueCode: string }) => (
    <nav data-testid="mock-league-menu">{leagueCode}</nav>
  ),
}));

vi.mock('@/features/leagues/create-league-modal', () => ({
  CreateLeagueModal: ({
    isOpen,
    onClose,
    onCreated,
  }: {
    isOpen: boolean;
    onClose: () => void;
    onCreated: (leagueCode: string) => void;
  }) => (
    isOpen ? (
      <div data-testid="mock-create-league-modal">
        <button data-testid="mock-create-league-modal-close" onClick={onClose} type="button">
          Close
        </button>
        <button data-testid="mock-create-league-modal-created" onClick={() => onCreated('NEWLEAGUE')} type="button">
          Created
        </button>
      </div>
    ) : null
  ),
}));

function renderAppShell(initialEntries = ['/league/LEAGUE1']) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={initialEntries}>
        <Routes>
          <Route element={<AppShell />} path="/">
            <Route element={<div data-testid="mock-home">Home</div>} index />
            <Route element={<div data-testid="mock-outlet">Outlet</div>} path="league/:leagueCode/*" />
            <Route element={<div data-testid="mock-outlet">Outlet</div>} path="*" />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('AppShell', () => {
  afterEach(() => {
    listLeaguesMock.mockReset();
    clearSessionMock.mockReset();
    mockLogger.debug.mockReset();
    mockLogger.info.mockReset();
    mockLogger.warn.mockReset();
    mockLogger.error.mockReset();
    mockLogger.fatal.mockReset();
    mockLogger.child.mockClear();
    authState.isAuthenticated = true;
    authState.isLoading = false;
    authState.isRootAdmin = false;
    authState.user = {
      id: 'user-1',
      firstName: 'Derek',
      lastName: 'Dorazio',
    };
    authState.clearSession = clearSessionMock;
  });

  it('logs app-shell load after leagues resolve for an authenticated user', async () => {
    clearSessionMock.mockResolvedValue(undefined);
    listLeaguesMock.mockResolvedValue({
      data: {
        leagues: [
          {
            id: 'league-1',
            leagueCode: 'LEAGUE1',
            name: 'League One',
            isActive: true,
            iconKey: 'clubhouse',
          },
        ],
        // #202 (A8) — the viewer's memberships travel beside the list, once, instead of a
        // `leagueRelationship` block repeated on every league.
        memberships: [
          {
            id: 'league-membership-1',
            leagueId: 'league-1',
            userId: 'user-1',
            role: 'COMMISSIONER',
            status: 'ACTIVE',
            joinedAt: '2026-04-15T00:00:00.000Z',
            createdAt: '2026-04-15T00:00:00.000Z',
            updatedAt: '2026-04-15T00:00:00.000Z',
          },
        ],
        commissionerLeagueIds: [],
        offeredLeagueIds: ['league-1', 'league-membership-1'],
        runningLeagueIds: [],
        runsOnlyInactiveLeagues: false,
        openContests: [],
      },
    });

    renderAppShell();

    await screen.findByTestId('mock-outlet');
    expect(screen.getByText('Primetime Commissioner')).toBeInTheDocument();
    expect(screen.getByText('The ultimate game-day contest manager')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Help' })).not.toBeInTheDocument();
    // #260 — the disabled notifications button is gone with the feature it stood in for.
    expect(screen.queryByTestId('app-shell-notifications')).not.toBeInTheDocument();

    expect(screen.getByTestId('mock-league-menu')).toHaveTextContent('LEAGUE1');
    await waitFor(() =>
      expect(mockLogger.info).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'appShell.loaded',
        }),
        expect.any(String),
      ),
    );
  });

  it('logs the expected negative branch when league loading fails', async () => {
    clearSessionMock.mockResolvedValue(undefined);
    listLeaguesMock.mockRejectedValue(new Error('League list unavailable'));

    renderAppShell();

    await screen.findByTestId('mock-outlet');
    await waitFor(() =>
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'appShell.leagues.failed',
        }),
        expect.any(String),
      ),
    );
  });

  it('forwards isRootAdmin from auth into the account menu', async () => {
    clearSessionMock.mockResolvedValue(undefined);
    listLeaguesMock.mockResolvedValue({ data: { leagues: [], memberships: [], commissionerLeagueIds: [], offeredLeagueIds: [], runningLeagueIds: [], runsOnlyInactiveLeagues: false, openContests: [] } });
    authState.isRootAdmin = true;

    renderAppShell();

    await screen.findByTestId('mock-outlet');
    expect(await screen.findByTestId('mock-account-menu-is-root-admin')).toHaveTextContent('true');
  });

  it('forwards a false isRootAdmin for regular members', async () => {
    clearSessionMock.mockResolvedValue(undefined);
    listLeaguesMock.mockResolvedValue({
      data: {
        leagues: [
          {
            id: 'league-1',
            leagueCode: 'LEAGUE1',
            name: 'League One',
            isActive: true,
            iconKey: 'clubhouse',
          },
        ],
        // #202 (A8) — no membership: this viewer belongs to the league but does not
        // commission it, which is what the absent commissioner edge says.
        memberships: [],
        commissionerLeagueIds: [],
        offeredLeagueIds: ['league-1'],
        runningLeagueIds: [],
        runsOnlyInactiveLeagues: false,
        openContests: [],
      },
    });
    authState.isRootAdmin = false;

    renderAppShell();

    await screen.findByTestId('mock-outlet');
    expect(await screen.findByTestId('mock-account-menu-is-root-admin')).toHaveTextContent('false');
  });

  it('shows no league menu outside a league', async () => {
    clearSessionMock.mockResolvedValue(undefined);
    listLeaguesMock.mockResolvedValue({ data: { leagues: [], memberships: [], commissionerLeagueIds: [], offeredLeagueIds: [], runningLeagueIds: [], runsOnlyInactiveLeagues: false, openContests: [] } });

    renderAppShell(['/welcome']);

    await screen.findByTestId('mock-outlet');
    expect(screen.queryByTestId('mock-league-menu')).not.toBeInTheDocument();
  });

  it('hides the league menu inside Commissioner tools, which has its own area header', async () => {
    clearSessionMock.mockResolvedValue(undefined);
    listLeaguesMock.mockResolvedValue({ data: { leagues: [], memberships: [], commissionerLeagueIds: [], offeredLeagueIds: [], runningLeagueIds: [], runsOnlyInactiveLeagues: false, openContests: [] } });

    renderAppShell(['/league/LEAGUE1/admin']);

    await screen.findByTestId('mock-outlet');
    expect(screen.queryByTestId('mock-league-menu')).not.toBeInTheDocument();
  });

  it('shows root admins the league menu when they look at a league', async () => {
    clearSessionMock.mockResolvedValue(undefined);
    authState.isRootAdmin = true;

    renderAppShell(['/league/LEAGUE1/teams']);

    expect(await screen.findByTestId('mock-league-menu')).toHaveTextContent('LEAGUE1');
    expect(listLeaguesMock).not.toHaveBeenCalled();
  });

  it('pool-master-dxd.29 does not load or render league navigation on root-admin manage routes', async () => {
    clearSessionMock.mockResolvedValue(undefined);
    authState.isRootAdmin = true;

    renderAppShell(['/manage/activity']);

    await screen.findByTestId('mock-outlet');
    expect(listLeaguesMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('mock-league-selector-create')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mock-league-menu')).not.toBeInTheDocument();
  });

  it('pool-master-dxd.33 does not load member league shell while a root admin login redirects from root', async () => {
    clearSessionMock.mockResolvedValue(undefined);
    authState.isRootAdmin = true;

    renderAppShell(['/']);

    expect(await screen.findByTestId('mock-account-menu-is-root-admin')).toHaveTextContent('true');
    expect(listLeaguesMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('mock-league-selector-create')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mock-league-menu')).not.toBeInTheDocument();
  });

  it.each([
    ['a league page', '/league/LEAGUE1'],
    ['How to Play', '/how-to-play'],
    ['Plans', '/plans'],
    ['an event page', '/play/football/championship-weekend'],
  ])('makes the header brand a Home link to / on %s, signed in and signed out', async (_page, path) => {
    listLeaguesMock.mockResolvedValue({ data: { leagues: [], memberships: [], commissionerLeagueIds: [], offeredLeagueIds: [], runningLeagueIds: [], runsOnlyInactiveLeagues: false, openContests: [] } });
    const { unmount } = renderAppShell([path]);

    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/');
    expect(screen.getByTestId('app-shell-home')).toHaveTextContent(PRODUCT_NAME);
    await waitFor(() => expect(listLeaguesMock).toHaveBeenCalled());
    unmount();

    authState.isAuthenticated = false;
    renderAppShell([path]);

    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/');
  });

  it('takes a member home when they follow the header brand from a page outside their league', async () => {
    listLeaguesMock.mockResolvedValue({ data: { leagues: [], memberships: [], commissionerLeagueIds: [], offeredLeagueIds: [], runningLeagueIds: [], runsOnlyInactiveLeagues: false, openContests: [] } });
    renderAppShell(['/how-to-play']);

    fireEvent.click(screen.getByRole('link', { name: 'Home' }));

    expect(await screen.findByTestId('mock-home')).toBeInTheDocument();
  });

  it('links a signed-out visitor to How to Play and Plans from the header and the footer', () => {
    authState.isAuthenticated = false;

    renderAppShell(['/']);

    expect(screen.getByTestId('app-shell-how-to-play')).toHaveAttribute('href', '/how-to-play');
    expect(screen.getByTestId('app-shell-footer-how-to-play')).toHaveAttribute('href', '/how-to-play');
    expect(screen.getByTestId('app-shell-plans')).toHaveAttribute('href', '/plans');
    expect(screen.getByTestId('app-shell-footer-plans')).toHaveAttribute('href', '/plans');
  });

  it('makes the footer links at least 44px tall on a phone, so a thumb can hit How to Play', () => {
    authState.isAuthenticated = false;

    renderAppShell(['/']);

    expect(screen.getByTestId('app-shell-footer-how-to-play')).toHaveClass('max-sm:min-h-11', 'max-sm:items-center');
    expect(screen.getByTestId('app-shell-footer-plans')).toHaveClass('max-sm:min-h-11');
  });

  it('keeps How to Play and Plans in a signed-in member\'s footer, with the header given to their account menu', async () => {
    listLeaguesMock.mockResolvedValue({ data: { leagues: [], memberships: [], commissionerLeagueIds: [], offeredLeagueIds: [], runningLeagueIds: [], runsOnlyInactiveLeagues: false, openContests: [] } });

    renderAppShell(['/welcome']);

    expect(screen.getByTestId('app-shell-footer-how-to-play')).toHaveAttribute('href', '/how-to-play');
    expect(screen.getByTestId('app-shell-footer-plans')).toHaveAttribute('href', '/plans');
    expect(screen.queryByTestId('app-shell-how-to-play')).not.toBeInTheDocument();
    expect(screen.queryByTestId('app-shell-plans')).not.toBeInTheDocument();
    await waitFor(() => expect(listLeaguesMock).toHaveBeenCalled());
  });

  it('pool-master-fo5.5 does not render debug route copy for signed-out users', () => {
    authState.isAuthenticated = false;

    renderAppShell(['/']);

    expect(screen.getByText('Primetime Commissioner')).toBeInTheDocument();
    expect(screen.getByText('The ultimate game-day contest manager')).toBeInTheDocument();
    expect(screen.queryByText(/Current route/i)).not.toBeInTheDocument();
    expect(listLeaguesMock).not.toHaveBeenCalled();
  });

  it('logs logout completion when the app-shell logout action succeeds', async () => {
    clearSessionMock.mockResolvedValue(undefined);
    listLeaguesMock.mockResolvedValue({
      data: {
        leagues: [],
        memberships: [],
        commissionerLeagueIds: [],
        offeredLeagueIds: [],
        runningLeagueIds: [],
        runsOnlyInactiveLeagues: false,
        openContests: [],
      },
    });

    renderAppShell();

    fireEvent.click(await screen.findByTestId('mock-account-menu-logout'));

    await waitFor(() => expect(clearSessionMock).toHaveBeenCalledTimes(1));
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'appShell.logout.completed',
      }),
      expect.any(String),
    );
  });

  it('pool-master-dxd.21 derives league context from router params instead of pathname regex', () => {
    expect(appShellSource).not.toContain('location.pathname.match');
    expect(appShellSource).toContain('useParams');
  });

  it('opens the create-league dialog from the league selector and closes it again', async () => {
    listLeaguesMock.mockResolvedValue({ data: { leagues: [], memberships: [], commissionerLeagueIds: [], offeredLeagueIds: [], runningLeagueIds: [], runsOnlyInactiveLeagues: false, openContests: [] } });

    renderAppShell();

    fireEvent.click(await screen.findByTestId('mock-league-selector-create'));
    expect(await screen.findByTestId('mock-create-league-modal')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mock-create-league-modal-close'));

    await waitFor(() => expect(screen.queryByTestId('mock-create-league-modal')).not.toBeInTheDocument());
  });

  it('opens the join-by-code dialog from the league selector for a member already in a league, and closes it on Cancel', async () => {
    listLeaguesMock.mockResolvedValue({ data: { leagues: [], memberships: [], commissionerLeagueIds: [], offeredLeagueIds: [], runningLeagueIds: [], runsOnlyInactiveLeagues: false, openContests: [] } });

    renderAppShell();

    fireEvent.click(await screen.findByTestId('mock-league-selector-join'));
    expect(await screen.findByRole('dialog', { name: 'Join another league' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByTestId('join-league-modal')).not.toBeInTheDocument());
  });

  it('opens the create-league dialog when the page is reached with createLeague=1 in the address', async () => {
    listLeaguesMock.mockResolvedValue({ data: { leagues: [], memberships: [], commissionerLeagueIds: [], offeredLeagueIds: [], runningLeagueIds: [], runsOnlyInactiveLeagues: false, openContests: [] } });

    renderAppShell(['/league/LEAGUE1?createLeague=1']);

    expect(await screen.findByTestId('mock-create-league-modal')).toBeInTheDocument();
  });

  it('closes the create-league dialog and goes to the new league once it is created', async () => {
    listLeaguesMock.mockResolvedValue({ data: { leagues: [], memberships: [], commissionerLeagueIds: [], offeredLeagueIds: [], runningLeagueIds: [], runsOnlyInactiveLeagues: false, openContests: [] } });

    renderAppShell();

    fireEvent.click(await screen.findByTestId('mock-league-selector-create'));
    fireEvent.click(await screen.findByTestId('mock-create-league-modal-created'));

    await waitFor(() => expect(screen.getByTestId('mock-league-menu')).toHaveTextContent('NEWLEAGUE'));
    expect(screen.queryByTestId('mock-create-league-modal')).not.toBeInTheDocument();
  });

  it('goes to the league a member picks in the league selector', async () => {
    listLeaguesMock.mockResolvedValue({ data: { leagues: [], memberships: [], commissionerLeagueIds: [], offeredLeagueIds: [], runningLeagueIds: [], runsOnlyInactiveLeagues: false, openContests: [] } });

    renderAppShell(['/league/OTHER']);

    expect(await screen.findByTestId('mock-league-menu')).toHaveTextContent('OTHER');
    fireEvent.click(screen.getByTestId('mock-league-selector-navigate'));

    await waitFor(() => expect(screen.getByTestId('mock-league-menu')).toHaveTextContent('LEAGUE1'));
  });

  it('labels the account menu "Account" when the signed-in user has no name on record', async () => {
    authState.user = null;
    listLeaguesMock.mockResolvedValue({ data: { leagues: [], memberships: [], commissionerLeagueIds: [], offeredLeagueIds: [], runningLeagueIds: [], runsOnlyInactiveLeagues: false, openContests: [] } });

    renderAppShell(['/plans']);

    expect(await screen.findByTestId('mock-account-menu-logout')).toHaveTextContent('Logout Account');
  });
});
