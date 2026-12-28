import { sportWord } from '@poolmaster/contract/display-strings';
import { Sport } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { catalogLeague, catalogSetup, catalogSport, catalogTile } from '@/test/contest-catalog-fixture';
import { LeagueContestTypesPage } from './league-contest-types-page';

const { getLeagueByCodeMock, getContestTypesCatalogMock, mockLogger } = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockImplementation(() => logger);
  return {
    getLeagueByCodeMock: vi.fn(),
    getContestTypesCatalogMock: vi.fn(),
    mockLogger: logger,
  };
});

bindApiMocks({
  getLeagueByCode: getLeagueByCodeMock,
  getContestTypesCatalog: getContestTypesCatalogMock,
});

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, isRootAdmin: false, user: { id: 'user-1' }, clearSession: vi.fn() }),
}));

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

const NFL = '80300000-0000-4000-8000-000000000001';
const NBA = '80300000-0000-4000-8000-000000000002';

/** The NFL's tiered setups (a default and a variation) and its pick'em; the NBA's tiered. */
const CATALOG = [
  catalogSport(Sport.FOOTBALL, 'Football', 'football', [catalogLeague(NFL, 'NFL', [
    catalogTile('TIERED', catalogSetup('nfl-tiered-doubling'), [catalogSetup('nfl-tiered-doubling-upset-bonus')]),
    catalogTile('PICK_EM', catalogSetup('nfl-pick-em-straight-up', 'tpl-nfl-pick-em')),
  ])]),
  catalogSport(Sport.BASKETBALL, 'Basketball', 'basketball', [catalogLeague(NBA, 'NBA', [catalogTile('TIERED', catalogSetup('nba-tiered-doubling'))])]),
];

function primeMocks(role: 'COMMISSIONER' | 'MEMBER', { isActive = true, sports = CATALOG }: { isActive?: boolean; sports?: typeof CATALOG } = {}) {
  getLeagueByCodeMock.mockResolvedValue({
    data: {
      league: { id: 'league-1', leagueCode: 'BIGDAWGS', name: 'Big Dawgs', isActive, iconKey: 'TROPHY', memberCount: 2, activeContestCount: 0, createdAt: '2026-04-15T00:00:00.000Z' },
      membership: { id: 'membership-1', leagueId: 'league-1', userId: 'user-1', role, status: 'ACTIVE', joinedAt: '2026-04-15T00:00:00.000Z', createdAt: '2026-04-15T00:00:00.000Z', updatedAt: '2026-04-15T00:00:00.000Z' },
      squadMembership: null,
    },
  });
  getContestTypesCatalogMock.mockResolvedValue({ data: { sports } });
}

function renderPage(path = '/league/BIGDAWGS/admin/contest-types') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<LeagueContestTypesPage />} path="/league/:leagueCode/admin/contest-types" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  for (const mock of [getLeagueByCodeMock, getContestTypesCatalogMock]) {
    mock.mockReset();
  }
});

describe('League › Contest types', () => {
  it('shows every contest type by sport and sport league, each tile with its default\'s name and description and its variations', async () => {
    primeMocks('MEMBER');
    renderPage();

    const football = await screen.findByTestId('contest-types-sport-FOOTBALL');
    expect(within(football).getByText('Football')).toBeInTheDocument();
    expect(within(football).getByText('NFL')).toBeInTheDocument();
    const tiered = within(football).getByTestId('contest-type-nfl-nfl-tiered-doubling');
    expect(tiered).toHaveTextContent('nfl-tiered-doubling name');
    expect(tiered).toHaveTextContent('nfl-tiered-doubling description.');
    expect(within(tiered).getByTestId('contest-type-nfl-nfl-tiered-doubling-variations')).toHaveTextContent('nfl-tiered-doubling-upset-bonus name');
    expect(screen.getByTestId('contest-types-sport-BASKETBALL')).toHaveTextContent('NBA');
  });

  describe('a sport whose leagues each have their own copy of the same contest types', () => {
    const PGA = '80300000-0000-4000-8000-000000000011';
    const LPGA = '80300000-0000-4000-8000-000000000012';
    const THOROUGHBRED = '80300000-0000-4000-8000-000000000013';
    /** Each tour's tiles: its own copies of the setups (#1825), the PGA TOUR's with one more variation. */
    const tour = (sportLeagueId: string, name: string, suffix: string, extra: ReturnType<typeof catalogSetup>[] = []) => catalogLeague(sportLeagueId, name, [
      catalogTile('TIERED', catalogSetup('golf-tiered-pick-6', `tpl-golf-tiered${suffix}`), [catalogSetup('golf-tiered-pick-12', `tpl-golf-tiered-12${suffix}`), ...extra]),
      catalogTile('BUDGET_PICK', catalogSetup('golf-budget-pick-6-best-4', `tpl-golf-budget${suffix}`)),
      catalogTile('RANDOM_DRAW', catalogSetup('golf-quick-pick-6', `tpl-golf-quick${suffix}`)),
    ]);
    const GOLF_CATALOG = [
      catalogSport(Sport.GOLF, 'Golf', 'golf', [tour(PGA, 'PGA TOUR', '', [catalogSetup('pga-tour-tiered-top-four-tiers')]), tour(LPGA, 'LPGA Tour', '-lpga')]),
      catalogSport(Sport.HORSE_RACING, 'Horse racing', 'horse-racing', [catalogLeague(THOROUGHBRED, 'US Thoroughbred', [catalogTile('TIERED', catalogSetup('horse-racing-tiered'))])]),
    ];

    it('shows a chosen league every contest type it can run, each format led by its default with its other setups as variations, with no "Every tournament" section', async () => {
      primeMocks('MEMBER', { sports: GOLF_CATALOG });
      renderPage('/league/BIGDAWGS/admin/contest-types?sport=golf&league=pga-tour');

      const golfSection = await screen.findByTestId('contest-types-sport-GOLF');
      expect(golfSection).not.toHaveTextContent('Every tournament');
      expect(golfSection).not.toHaveTextContent('LPGA Tour');
      expect(within(golfSection).getByTestId('contest-type-pga-tour-golf-tiered-pick-6-variations')).toHaveTextContent('pga-tour-tiered-top-four-tiers name');
      expect(within(golfSection).getByTestId('contest-type-pga-tour-golf-budget-pick-6-best-4')).toBeInTheDocument();
      expect(within(golfSection).getByTestId('contest-type-pga-tour-golf-quick-pick-6')).toBeInTheDocument();
    });

    it('shows a chosen sport one section per league, each with all its contest types, and counts the contest types listed beside each sport', async () => {
      primeMocks('MEMBER', { sports: GOLF_CATALOG });
      renderPage('/league/BIGDAWGS/admin/contest-types?sport=golf');

      const golfSection = await screen.findByTestId('contest-types-sport-GOLF');
      expect(within(golfSection).getAllByRole('heading', { level: 4 }).map((heading) => heading.textContent).filter((name) => name === 'PGA TOUR' || name === 'LPGA Tour')).toEqual(['PGA TOUR', 'LPGA Tour']);
      expect(within(golfSection).getByTestId('contest-type-pga-tour-golf-tiered-pick-6')).toBeInTheDocument();
      expect(within(golfSection).getByTestId('contest-type-lpga-tour-golf-tiered-pick-6')).toBeInTheDocument();
      expect(within(golfSection).getByTestId('contest-type-lpga-tour-golf-quick-pick-6')).toBeInTheDocument();
      const column = screen.getByRole('navigation', { name: 'Sports and leagues' });
      // Golf: three types under each of its two tours; horse racing: one under US Thoroughbred.
      expect(within(column).getAllByRole('link').map((link) => link.textContent)).toEqual(['All sports', 'Golf 6', 'PGA TOUR', 'LPGA Tour', 'Horse racing 1']);
    });

    it('links every setup of every league to Create contest with that league chosen, all year, whatever events are coming up', async () => {
      primeMocks('COMMISSIONER', { sports: GOLF_CATALOG });
      renderPage('/league/BIGDAWGS/admin/contest-types?sport=golf');

      expect(await screen.findByTestId('contest-type-pga-tour-create-golf-budget-pick-6-best-4'))
        .toHaveAttribute('href', `/league/BIGDAWGS/admin/contests/new?template=tpl-golf-budget&sportLeague=${PGA}`);
      expect(screen.getByTestId('contest-type-lpga-tour-create-golf-budget-pick-6-best-4'))
        .toHaveAttribute('href', `/league/BIGDAWGS/admin/contests/new?template=tpl-golf-budget-lpga&sportLeague=${LPGA}`);
      expect(screen.getByTestId('contest-type-lpga-tour-create-golf-tiered-pick-12'))
        .toHaveAttribute('href', `/league/BIGDAWGS/admin/contests/new?template=tpl-golf-tiered-12-lpga&sportLeague=${LPGA}`);
      expect(screen.queryByText('No upcoming events yet')).not.toBeInTheDocument();
    });
  });

  it('narrows the page with the same sport and league column as How to Play: a sport shows only its section, a league only its group, and All sports every one', async () => {
    primeMocks('MEMBER');
    renderPage('/league/BIGDAWGS/admin/contest-types?sport=basketball');

    expect(await screen.findByTestId('contest-types-sport-BASKETBALL')).toHaveTextContent('NBA');
    expect(screen.queryByTestId('contest-types-sport-FOOTBALL')).not.toBeInTheDocument();
    const column = screen.getByRole('navigation', { name: 'Sports and leagues' });
    expect(within(column).getAllByRole('link').map((link) => link.textContent)).toEqual(['All sports', 'Football 2', 'Basketball 1', 'NBA']);
    expect(within(column).getByRole('link', { current: 'page' })).toHaveTextContent('Basketball');

    fireEvent.click(screen.getByTestId('contest-types-leagues-column-football'));
    fireEvent.click(within(column).getByRole('link', { name: 'NFL' }));
    expect(screen.getByTestId('contest-types-sport-FOOTBALL')).toHaveTextContent('nfl-tiered-doubling name');
    expect(screen.queryByTestId('contest-types-sport-BASKETBALL')).not.toBeInTheDocument();

    fireEvent.click(within(column).getByRole('link', { name: 'All sports' }));
    expect(screen.getByTestId('contest-types-sport-FOOTBALL')).toBeInTheDocument();
    expect(screen.getByTestId('contest-types-sport-BASKETBALL')).toBeInTheDocument();
  });

  it('switches sport on a phone with the same chip row and "Every league you can run" card as How to Play', async () => {
    primeMocks('MEMBER');
    renderPage('/league/BIGDAWGS/admin/contest-types?sport=football&league=nfl');

    expect(await screen.findByTestId('contest-types-sport-FOOTBALL')).toHaveTextContent('nfl-tiered-doubling name');
    const chips = screen.getByRole('navigation', { name: 'Sport' });
    fireEvent.click(within(chips).getByRole('link', { name: 'Clear NFL' }));
    expect(within(screen.getByRole('navigation', { name: 'Sport' })).getByRole('link', { current: 'page' })).toHaveTextContent('Football');

    fireEvent.click(within(screen.getByTestId('contest-types-every-league')).getByRole('link', { name: 'NBA' }));
    expect(screen.getByTestId('contest-types-sport-BASKETBALL')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-types-sport-FOOTBALL')).not.toBeInTheDocument();
  });

  it('keeps each sport\'s line behind its section\'s (?), and shows no inactive notice on an active league', async () => {
    primeMocks('COMMISSIONER');
    renderPage();

    const football = await screen.findByTestId('contest-types-sport-FOOTBALL');
    expect(football).not.toHaveTextContent(sportWord(Sport.FOOTBALL, 'blurb'));
    fireEvent.click(within(football).getByRole('button', { name: 'How this section works' }));
    expect(screen.getByTestId('contest-types-sport-FOOTBALL-help-callout')).toHaveTextContent(sportWord(Sport.FOOTBALL, 'blurb'));
    expect(screen.queryByTestId('contest-types-inactive')).not.toBeInTheDocument();
  });

  it('keeps a variation\'s description behind its (?) help tip, shown on a tap, not in a title tooltip', async () => {
    primeMocks('MEMBER');
    renderPage();

    const variations = await screen.findByTestId('contest-type-nfl-nfl-tiered-doubling-variations');
    expect(variations).not.toHaveTextContent('nfl-tiered-doubling-upset-bonus description.');
    fireEvent.click(within(variations).getByRole('button', { name: 'How nfl-tiered-doubling-upset-bonus name works' }));
    expect(screen.getByTestId('contest-type-nfl-nfl-tiered-doubling-upset-bonus-help-callout')).toHaveTextContent('nfl-tiered-doubling-upset-bonus description.');
  });

  it('gives the commissioner of an inactive league the same create links, leaving the refusal to the API', async () => {
    primeMocks('COMMISSIONER', { isActive: false });
    renderPage();

    expect(await screen.findByTestId('contest-type-nfl-create-nfl-pick-em-straight-up')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-types-inactive')).not.toBeInTheDocument();
  });

  it('says the full set of contests is available throughout the year, above the contest types', async () => {
    primeMocks('MEMBER');
    renderPage();

    expect(await screen.findByTestId('contest-types-full-set')).toHaveTextContent('This is the full set of contests available throughout the year.');
  });

  it('says the contest types could not be loaded when the catalog fails, rather than showing an empty menu', async () => {
    primeMocks('MEMBER');
    getContestTypesCatalogMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'boom' } }, response: { status: 500 } });
    renderPage();

    expect(await screen.findByText("We couldn't load the contest types.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
