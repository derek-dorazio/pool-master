import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockApi } from '@/test/msw-api';
import { championshipWeekendFixture } from '@/features/event-pages/event-page-test-fixtures';
import { WelcomePage } from './leagues-page';
import { RECENT_LEAGUE_COOKIE } from './league-routing';
import { apiSuccess, buildLeague, buildLeagueMembership, listLeaguesData } from './test/fixtures';

const {
  authState,
  sharedStateCalls,
} = vi.hoisted(() => ({
  authState: {
    isRootAdmin: false,
    user: {
      id: 'user-1',
      firstName: 'Derek',
      lastName: 'Dorazio',
      name: 'Derek Dorazio',
    },
  },
  sharedStateCalls: {
    empty: vi.fn(),
    error: vi.fn(),
    loading: vi.fn(),
  },
}));

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => authState,
}));

vi.mock('@/features/shared/ui/state', () => ({
  EmptyState: (props: {
    action?: ReactNode;
    body?: ReactNode;
    testId?: string;
    title?: ReactNode;
  }) => {
    sharedStateCalls.empty(props);

    return (
      <section data-testid={props.testId}>
        <div data-testid="shared-empty-state" />
        {props.title ? <h2>{props.title}</h2> : null}
        {props.body ? <p>{props.body}</p> : null}
        {props.action}
      </section>
    );
  },
  ErrorState: (props: {
    action?: ReactNode;
    body?: ReactNode;
    testId?: string;
    title?: ReactNode;
  }) => {
    sharedStateCalls.error(props);

    return (
      <section data-testid={props.testId}>
        <div data-testid="shared-error-state" />
        {props.title ? <h2>{props.title}</h2> : null}
        {props.body ? <p>{props.body}</p> : null}
        {props.action}
      </section>
    );
  },
  LoadingState: (props: {
    action?: ReactNode;
    body?: ReactNode;
    testId?: string;
    title?: ReactNode;
  }) => {
    sharedStateCalls.loading(props);

    return (
      <section data-testid={props.testId}>
        <div data-testid="shared-loading-state" />
        {props.title ? <h2>{props.title}</h2> : null}
        {props.body ? <p>{props.body}</p> : null}
        {props.action}
      </section>
    );
  },
}));

function LeagueHomeDestination() {
  const { leagueCode } = useParams<{ leagueCode: string }>();
  return <div data-testid="league-home-destination">League home {leagueCode}</div>;
}

function renderWelcomePage(initialEntries = ['/welcome']) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: 2,
        retryDelay: 1,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={initialEntries}>
        <Routes>
          <Route element={<WelcomePage />} path="/welcome" />
          <Route
            element={<LeagueHomeDestination />}
            path="/league/:leagueCode"
          />
          <Route
            element={<div data-testid="manage-sports-destination" />}
            path="/manage/sports"
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('pool-master-rop.23: WelcomePage generated DTO fixtures', () => {
  beforeEach(() => {
    mockApi.listLeagues.mockReset();
    sharedStateCalls.empty.mockClear();
    sharedStateCalls.error.mockClear();
    sharedStateCalls.loading.mockClear();
  });

  it('welcomes with no trailing comma or name while the signed-in user is still loading', async () => {
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData([])));
    const signedIn = authState.user;
    const loadingAuth: { user: typeof signedIn | null } = authState;
    loadingAuth.user = null;
    try {
      renderWelcomePage();

      expect(await screen.findByRole('heading', { level: 1, name: 'Welcome to Primetime Commissioner' })).toBeInTheDocument();
    } finally {
      loadingAuth.user = signedIn;
    }
  });

  it('heads a member with no leagues with the welcome and Create league, over a Your leagues section saying there are none yet', async () => {
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData([])));

    renderWelcomePage();

    expect(await screen.findByRole('heading', { level: 1, name: /^Welcome to Primetime Commissioner, .*[^.]$/ })).toBeInTheDocument();
    expect(screen.getByTestId('authenticated-landing')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Your leagues' })).toHaveAttribute('data-testid', 'authenticated-landing-empty');
    expect(screen.getByTestId('authenticated-landing-empty-line')).toHaveTextContent('No leagues yet.');
    expect(screen.queryByText(/Once you create leagues|Start by creating/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('welcome-create-league'));
    expect(screen.getByRole('button', { name: 'Create league' })).toBeInTheDocument();
  });

  it('shows a member with no leagues the Coming up row, each card linking to its event page', async () => {
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData([])));
    mockApi.listEventPages.mockResolvedValue(apiSuccess({ eventPages: [championshipWeekendFixture()] }));

    renderWelcomePage();

    const card = await screen.findByTestId('welcome-coming-up-championship-weekend');
    expect(card).toHaveAttribute('href', '/play/football/nfl/championship-weekend');
    expect(card).toHaveTextContent('Championship Weekend');
  });

  it('pool-master-rop.63: renders the shared loading state while leagues load', () => {
    mockApi.listLeagues.mockImplementation(() => new Promise(() => {}));

    renderWelcomePage();

    expect(screen.getByTestId('authenticated-landing-loading')).toBeInTheDocument();
    expect(screen.getByTestId('shared-loading-state')).toBeInTheDocument();
    expect(sharedStateCalls.loading).toHaveBeenCalledWith(
      expect.objectContaining({
        body: 'Loading your leagues...',
        testId: 'authenticated-landing-loading',
      }),
    );
  });

  it('pool-master-rop.63: preserves redirect into the resolved league context', async () => {
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData([
      buildLeague({
        id: 'league-1',
        leagueCode: 'LEAGUE1',
        name: 'League One',
        memberCount: 10,
        activeContestCount: 2,
        createdAt: '2026-04-20T12:00:00.000Z',
      }),
    ])));

    renderWelcomePage();

    expect(await screen.findByTestId('league-home-destination')).toBeInTheDocument();
  });

  it('pool-master-dxd.15/pool-master-rop.63: uses the shared no-retry leagues query policy and shared error state', async () => {
    mockApi.listLeagues.mockResolvedValue({
      error: {
        error: {
          code: 'LEAGUES_UNAVAILABLE',
          message: 'League list unavailable',
        },
      },
      response: { status: 500 },
    });

    renderWelcomePage();

    expect(await screen.findByTestId('authenticated-landing-error')).toBeInTheDocument();
    expect(screen.getByTestId('shared-error-state')).toBeInTheDocument();
    expect(sharedStateCalls.error).toHaveBeenCalledWith(
      expect.objectContaining({
        body: "We couldn't load your leagues.",
        testId: 'authenticated-landing-error',
      }),
    );
    await waitFor(() => expect(mockApi.listLeagues).toHaveBeenCalledTimes(1));
  });
});

describe('Landing a signed-in user on a league', () => {
  beforeEach(() => {
    authState.isRootAdmin = false;
    mockApi.listLeagues.mockReset();
    document.cookie = `${RECENT_LEAGUE_COOKIE}=; Path=/; Max-Age=0`;
  });

  const activeOlder = buildLeague({ id: 'league-active', leagueCode: 'ACTIVE1', createdAt: '2026-04-01T00:00:00.000Z' });
  const inactiveNewer = buildLeague({
    id: 'league-inactive', leagueCode: 'GONE1', isActive: false, createdAt: '2026-05-01T00:00:00.000Z',
  });

  it('lands a root admin on Manage\'s Sports page, not on a league page', async () => {
    authState.isRootAdmin = true;
    document.cookie = `${RECENT_LEAGUE_COOKIE}=ACTIVE1; Path=/`;
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData([activeOlder])));

    renderWelcomePage();

    expect(await screen.findByTestId('manage-sports-destination')).toBeInTheDocument();
    expect(screen.queryByTestId('league-home-destination')).not.toBeInTheDocument();
  });

  it('lands a member on their newest active league, skipping a newer league that is inactive', async () => {
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData(
      [activeOlder, inactiveNewer],
      [
        buildLeagueMembership({ id: 'm-1', leagueId: 'league-active', role: 'MEMBER' }),
        buildLeagueMembership({ id: 'm-2', leagueId: 'league-inactive', role: 'MEMBER' }),
      ],
    )));

    renderWelcomePage();

    expect(await screen.findByTestId('league-home-destination')).toHaveTextContent('League home ACTIVE1');
  });

  it('ignores a remembered league that is now inactive for a member', async () => {
    document.cookie = `${RECENT_LEAGUE_COOKIE}=GONE1; Path=/`;
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData(
      [activeOlder, inactiveNewer],
      [
        buildLeagueMembership({ id: 'm-1', leagueId: 'league-active', role: 'MEMBER' }),
        buildLeagueMembership({ id: 'm-2', leagueId: 'league-inactive', role: 'MEMBER' }),
      ],
    )));

    renderWelcomePage();

    expect(await screen.findByTestId('league-home-destination')).toHaveTextContent('League home ACTIVE1');
  });

  it('lists a member\'s leagues, each linking to its home, when they have more than one and no remembered league, rather than picking one', async () => {
    const activeNewest = buildLeague({ id: 'league-new', leagueCode: 'NEW1', name: 'Office Pool', createdAt: '2026-06-01T00:00:00.000Z' });
    const older = buildLeague({ id: 'league-old', leagueCode: 'OLD1', name: 'Family Pool', createdAt: '2026-04-01T00:00:00.000Z' });
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData([older, activeNewest])));

    renderWelcomePage();

    expect(await screen.findByTestId('welcome-league-NEW1')).toHaveAttribute('href', '/league/NEW1');
    expect(screen.getByTestId('welcome-league-OLD1')).toHaveAttribute('href', '/league/OLD1');
    expect(screen.getByText('Office Pool')).toBeInTheDocument();
    expect(screen.getByText('Family Pool')).toBeInTheDocument();
    expect(screen.queryByTestId('league-home-destination')).not.toBeInTheDocument();
  });

  it('honours a remembered active league over the newest one', async () => {
    const activeNewest = buildLeague({ id: 'league-new', leagueCode: 'NEW1', createdAt: '2026-06-01T00:00:00.000Z' });
    document.cookie = `${RECENT_LEAGUE_COOKIE}=ACTIVE1; Path=/`;
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData([activeOlder, activeNewest])));

    renderWelcomePage();

    expect(await screen.findByTestId('league-home-destination')).toHaveTextContent('League home ACTIVE1');
  });

  it('still lands a commissioner on their inactive league, which they are the one able to reactivate', async () => {
    document.cookie = `${RECENT_LEAGUE_COOKIE}=GONE1; Path=/`;
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData(
      [activeOlder, inactiveNewer],
      [
        buildLeagueMembership({ id: 'm-1', leagueId: 'league-active', role: 'MEMBER' }),
        buildLeagueMembership({ id: 'm-2', leagueId: 'league-inactive' }),
      ],
    )));

    renderWelcomePage();

    expect(await screen.findByTestId('league-home-destination')).toHaveTextContent('League home GONE1');
  });

  it('shows a member whose leagues are all inactive the zero-league welcome rather than a league they cannot select', async () => {
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData(
      [inactiveNewer],
      [buildLeagueMembership({ id: 'm-2', leagueId: 'league-inactive', role: 'MEMBER' })],
    )));

    renderWelcomePage();

    expect(await screen.findByTestId('authenticated-landing-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('league-home-destination')).not.toBeInTheDocument();
  });
});
