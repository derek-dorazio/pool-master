import { LeagueStatus } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockApi } from '@/test/msw-api';
import { championshipWeekendFixture } from '@/features/event-pages/event-page-test-fixtures';
import { WelcomePage } from './leagues-page';
import { RECENT_LEAGUE_COOKIE } from './league-routing';
import { apiSuccess, buildLeague, buildLeagueMembership, listLeaguesData } from './test/fixtures';

const { authState } = vi.hoisted(() => ({
  authState: {
    isRootAdmin: false,
    user: {
      id: 'user-1',
      firstName: 'Derek',
      lastName: 'Dorazio',
      name: 'Derek Dorazio',
    },
  },
}));

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => authState,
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
            element={<div data-testid="manage-findings-destination" />}
            path="/manage/findings"
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Welcome', () => {
  beforeEach(() => {
    mockApi.listLeagues.mockReset();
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

  it('asks a member with no leagues whether they are joining a league or starting one, each row opening its dialog by its button', async () => {
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData([])));

    renderWelcomePage();

    expect(await screen.findByRole('heading', { level: 1, name: /^Welcome to Primetime Commissioner, .*[^.]$/ })).toBeInTheDocument();
    expect(screen.getByTestId('welcome-choice-join')).toHaveTextContent('Someone already runs it and invited you.');
    expect(screen.getByTestId('welcome-choice-start')).toHaveTextContent('You\'ll be the commissioner.');
    expect(screen.getByRole('link', { name: /Join league/ })).toHaveAttribute('href', '/welcome?joinLeague=1');
    expect(screen.getByRole('link', { name: /Create league/ })).toHaveAttribute('href', '/welcome?createLeague=1');
  });

  it('shows a member with no leagues the Coming up row, each card linking to its event page', async () => {
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData([])));
    mockApi.listNextEventPages.mockResolvedValue(apiSuccess({ answeredAt: '2027-01-01T12:00:00.000Z', checkAgainAt: null, eventPages: [championshipWeekendFixture()] }));

    renderWelcomePage();

    const card = await screen.findByTestId('welcome-coming-up-championship-weekend');
    expect(card).toHaveAttribute('href', '/play/football/nfl/championship-weekend');
    expect(card).toHaveTextContent('Championship Weekend');
  });

  it('says the leagues are loading while they load', () => {
    mockApi.listLeagues.mockImplementation(() => new Promise(() => {}));

    renderWelcomePage();

    expect(screen.getByTestId('authenticated-landing-loading')).toHaveTextContent('Loading your leagues...');
  });

  it('sends a member with one league to its home', async () => {
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData([
      buildLeague({
        id: 'league-1',
        leagueCode: 'LEAGUE1',
        name: 'League One',
        createdAt: '2026-04-20T12:00:00.000Z',
      }),
    ])));

    renderWelcomePage();

    expect(await screen.findByTestId('league-home-destination')).toBeInTheDocument();
  });

  it('says the leagues did not load and reads them again only when Try again is pressed', async () => {
    mockApi.listLeagues.mockResolvedValue({
      error: {
        error: {
          code: 'LEAGUES_UNAVAILABLE',
          kind: 'INTERNAL',
          message: 'League list unavailable',
        },
      },
      response: { status: 500 },
    });

    renderWelcomePage();

    expect(await screen.findByTestId('authenticated-landing-error')).toHaveTextContent('We couldn\'t load your leagues.');
    await waitFor(() => expect(mockApi.listLeagues).toHaveBeenCalledTimes(1));
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData([])));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByTestId('welcome-first-run')).toBeInTheDocument();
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
    id: 'league-inactive', leagueCode: 'GONE1', status: LeagueStatus.INACTIVE, createdAt: '2026-05-01T00:00:00.000Z',
  });

  it('lands a root admin on Manage\'s start page, Findings, not on a league page', async () => {
    authState.isRootAdmin = true;
    document.cookie = `${RECENT_LEAGUE_COOKIE}=ACTIVE1; Path=/`;
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData([activeOlder])));

    renderWelcomePage();

    expect(await screen.findByTestId('manage-findings-destination')).toBeInTheDocument();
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

  it('shows each league on Welcome by its name alone, with no member count and nothing about its contests', async () => {
    const office = buildLeague({ id: 'league-new', leagueCode: 'NEW1', name: 'Office Pool', createdAt: '2026-06-01T00:00:00.000Z' });
    const family = buildLeague({ id: 'league-old', leagueCode: 'OLD1', name: 'Family Pool', createdAt: '2026-04-01T00:00:00.000Z' });
    mockApi.listLeagues.mockResolvedValue(apiSuccess(listLeaguesData([family, office])));

    renderWelcomePage();

    expect(await screen.findByTestId('welcome-league-NEW1')).toHaveTextContent(/^Office Pool$/);
    expect(screen.getByTestId('welcome-league-OLD1')).toHaveTextContent(/^Family Pool$/);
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

    expect(await screen.findByTestId('welcome-first-run')).toBeInTheDocument();
    expect(screen.queryByTestId('league-home-destination')).not.toBeInTheDocument();
  });
});
