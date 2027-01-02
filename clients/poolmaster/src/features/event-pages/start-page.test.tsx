import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LeagueOfferRefusal, LeagueRole, LeagueStatus } from '@poolmaster/contract';
import { Toaster } from '@/features/shared/ui';
import { displayString } from '@poolmaster/contract/display-strings';
import { bindApiMocks } from '@/test/msw-api';
import { buildLeague, buildLeagueMembership, listLeaguesData } from '@/features/leagues/test/fixtures';
import { buildPlanEntitlements } from '@/features/plans/test/fixtures';
import { championshipWeekendFixture } from './event-page-test-fixtures';
import { StartPage } from './start-page';

const { authState, getEventPageAtSportAddressMock, getEventPageMock, getContestOfferingAtSlotMock, listLeaguesMock, mockLogger } = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockImplementation(() => logger);
  return {
    authState: { isAuthenticated: true, isLoading: false, isRootAdmin: false, user: null },
    getEventPageAtSportAddressMock: vi.fn(),
    getEventPageMock: vi.fn(),
    getContestOfferingAtSlotMock: vi.fn(),
    listLeaguesMock: vi.fn(),
    mockLogger: logger,
  };
});

bindApiMocks({
  getEventPage: getEventPageMock,
  getEventPageAtSportAddress: getEventPageAtSportAddressMock,
  getContestOfferingAtSlot: getContestOfferingAtSlotMock,
  listLeagues: listLeaguesMock,
});

vi.mock('@/features/auth/auth-context', () => ({ useAuth: () => authState }));

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

const SQUARES = '/start?sport=football&league=nfl&page=championship-weekend&template=template-nfl-squares';
const BRACKET = '/start?sport=football&league=nfl&page=championship-weekend&template=template-nfl-bracket-doubling';

function LocationProbe() {
  const location = useLocation();
  return (
    <p data-testid="location" data-state={JSON.stringify(location.state)}>{`${location.pathname}${location.search}`}</p>
  );
}

function renderStart(entry: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<StartPage />} path="/start" />
          <Route element={<p>elsewhere</p>} path="*" />
        </Routes>
        <LocationProbe />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function leagueRun(code: string, overrides: Parameters<typeof buildLeague>[0] = {}) {
  return buildLeague({ id: `league-${code}`, leagueCode: code, name: `${code} league`, ...overrides });
}

function primeLeagues(leagues: ReturnType<typeof buildLeague>[], role: LeagueRole = LeagueRole.COMMISSIONER) {
  getEventPageMock.mockResolvedValue({ data: { eventPage: championshipWeekendFixture() } });
  getEventPageAtSportAddressMock.mockResolvedValue({ data: { eventPage: championshipWeekendFixture() } });
  listLeaguesMock.mockResolvedValue({
    data: listLeaguesData(leagues, leagues.map((league) => buildLeagueMembership({ id: `m-${league.id}`, leagueId: league.id, role }))),
  });
  getContestOfferingAtSlotMock.mockResolvedValue({ data: { existingContestId: null, sameFormatRunning: [], setUpRefusal: null } });
}

afterEach(() => {
  getEventPageMock.mockReset();
  getEventPageAtSportAddressMock.mockReset();
  getContestOfferingAtSlotMock.mockReset();
  listLeaguesMock.mockReset();
  authState.isAuthenticated = true;
  authState.isLoading = false;
});

describe('Start from an event page', () => {
  it('sends a signed-out visitor to create an account, keeping the start as the way back', () => {
    authState.isAuthenticated = false;

    renderStart(SQUARES);

    expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/);
    expect(JSON.parse(screen.getByTestId('location').getAttribute('data-state') ?? '{}')).toEqual({ authMode: 'register', from: SQUARES });
  });

  it('waits while the sign-in is still being looked up, never sending a signed-in commissioner to create an account', async () => {
    primeLeagues([leagueRun('OFFICE')]);
    authState.isAuthenticated = false;
    authState.isLoading = true;

    renderStart(SQUARES);

    expect(await screen.findByTestId('start-loading')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(SQUARES);
  });

  it('says it could not tell what to start, with the way on to How to Play, for an event that does not exist', async () => {
    primeLeagues([leagueRun('OFFICE')]);
    getEventPageMock.mockResolvedValue({ error: { error: { code: 'EVENT_PAGE_NOT_FOUND', kind: 'NOT_FOUND', message: 'No page.' } }, status: 404 });

    renderStart(SQUARES);

    expect(await screen.findByText("We couldn't tell what to start")).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See every way to play' })).toHaveAttribute('href', '/how-to-play');
  });

  it('takes the commissioner of one league straight to Create contest on the open offer\'s edition', async () => {
    primeLeagues([leagueRun('OFFICE')]);

    renderStart(SQUARES);

    expect(await screen.findByText(/admin\/contests\/new/)).toHaveTextContent(
      '/league/OFFICE/admin/contests/new/event-nfl-squares?template=template-nfl-squares&slot=season-slot-nfl-squares',
    );
  });

  it('reads the page at its full address, with its sport league, never the address from before the league was in it', async () => {
    primeLeagues([leagueRun('OFFICE')]);

    renderStart(SQUARES);

    expect(await screen.findByText(/admin\/contests\/new/)).toBeInTheDocument();
    expect(getEventPageMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' } }));
    expect(getEventPageAtSportAddressMock).not.toHaveBeenCalled();
  });

  it('still starts from a link made before the league was in the address, reading the page by sport and page', async () => {
    primeLeagues([leagueRun('OFFICE')]);

    renderStart('/start?sport=football&page=championship-weekend&template=template-nfl-squares');

    expect(await screen.findByText(/admin\/contests\/new/)).toBeInTheDocument();
    expect(getEventPageAtSportAddressMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportUrlSegment: 'football', urlSegment: 'championship-weekend' } }));
    expect(getEventPageMock).not.toHaveBeenCalled();
  });

  it('takes the commissioner of one league to its home when the offer is not open yet', async () => {
    primeLeagues([leagueRun('OFFICE')]);

    renderStart(BRACKET);

    expect(await screen.findByText(/^\/league\/OFFICE\?/)).toHaveTextContent(
      '/league/OFFICE?sport=football&league=nfl&page=championship-weekend&template=template-nfl-bracket-doubling',
    );
  });

  it('lists only the leagues the commissioner runs: Set up where it can, View where it has one, See plans where its year is used up', async () => {
    const capped = leagueRun('GOLF', { planEntitlements: buildPlanEntitlements({ caps: { ENTRIES_PER_CONTEST: null, SPORTS_LEAGUES_PER_YEAR: 5 } }) });
    primeLeagues([leagueRun('OFFICE'), leagueRun('FAMILY'), capped]);
    // The API answers that FAMILY already has a contest on exactly the offer's slots, and that
    // GOLF's year uses its plan's five, so createContest would refuse it.
    getContestOfferingAtSlotMock.mockImplementation(({ path, query }: { path: { id: string }; query: { templateId: string; seasonSlotId: string } }) => {
      const runsIt = path.id === 'league-FAMILY' && query.templateId === 'template-nfl-squares' && query.seasonSlotId === 'season-slot-nfl-squares';
      return Promise.resolve({
        data: {
          existingContestId: runsIt ? 'contest-sq' : null,
          sameFormatRunning: [],
          setUpRefusal: runsIt ? LeagueOfferRefusal.ALREADY_RUNNING : path.id === 'league-GOLF' ? LeagueOfferRefusal.SPORTS_LEAGUE_LIMIT_REACHED : null,
        },
      });
    });

    renderStart(SQUARES);

    await waitFor(() => { expect(screen.getByTestId('start-league-OFFICE')).toHaveAttribute('href', '/league/OFFICE/admin/contests/new/event-nfl-squares?template=template-nfl-squares&slot=season-slot-nfl-squares'); });
    expect(await screen.findByTestId('start-league-FAMILY-view')).toHaveAttribute('href', '/league/FAMILY/admin/contests/contest-sq');
    expect(await screen.findByTestId('start-league-GOLF-plans')).toHaveAttribute('href', '/league/GOLF/admin/plan');
    expect(screen.getByTestId('start-league-GOLF')).toHaveTextContent('sports leagues for 2027 are used');
    expect(screen.getByTestId('start-new-league')).toHaveTextContent('Start a new league instead');
  });

  it('says a league already has the contest, with no View to press, when the answer names no contest to open', async () => {
    primeLeagues([leagueRun('OFFICE'), leagueRun('FAMILY')]);
    getContestOfferingAtSlotMock.mockResolvedValue({ data: { existingContestId: null, sameFormatRunning: [], setUpRefusal: LeagueOfferRefusal.ALREADY_RUNNING } });

    renderStart(SQUARES);

    const family = await screen.findByTestId('start-league-FAMILY');
    await waitFor(() => { expect(family).toHaveTextContent(displayString('page.eventPages.startAlreadyHas', { contestType: 'Squares', name: 'Championship Weekend' })); });
    expect(within(screen.getByTestId('start-leagues')).queryByRole('link')).not.toBeInTheDocument();
  });

  it('makes a league no link while it is being checked, nor when the check fails, and says which', async () => {
    primeLeagues([leagueRun('OFFICE'), leagueRun('FAMILY')]);
    getContestOfferingAtSlotMock.mockImplementation(({ path }: { path: { id: string } }) => (path.id === 'league-FAMILY'
      ? new Promise(() => undefined)
      : Promise.resolve({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'boom' } }, response: { status: 500 } })));

    renderStart(SQUARES);

    const office = await screen.findByTestId('start-league-OFFICE');
    await waitFor(() => { expect(office).toHaveTextContent(displayString('page.shared.sectionRowValueFailed')); });
    expect(within(screen.getByTestId('start-league-FAMILY')).getByTestId('section-row-value-loading')).toBeInTheDocument();
    expect(within(screen.getByTestId('start-leagues')).queryByRole('link')).not.toBeInTheDocument();
  });

  it('runs one league\'s failed check again from its own row, which then leads to Create contest', async () => {
    primeLeagues([leagueRun('OFFICE'), leagueRun('FAMILY')]);
    const failed = new Set<string>();
    getContestOfferingAtSlotMock.mockImplementation(({ path }: { path: { id: string } }) => {
      if (path.id !== 'league-OFFICE' || failed.has(path.id)) return Promise.resolve({ data: { existingContestId: null, sameFormatRunning: [], setUpRefusal: null } });
      failed.add(path.id);
      return Promise.resolve({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'boom' } }, response: { status: 500 } });
    });
    renderStart(SQUARES);
    const calls = () => getContestOfferingAtSlotMock.mock.calls.length;
    const retry = await screen.findByTestId('start-league-OFFICE-retry');
    const before = calls();

    fireEvent.click(retry);

    await waitFor(() => { expect(screen.getByTestId('start-league-OFFICE')).toHaveAttribute('href', expect.stringContaining('/league/OFFICE/admin/contests/new/')); });
    expect(calls()).toBe(before + 1);
    expect(screen.queryByTestId('start-league-OFFICE-retry')).not.toBeInTheDocument();
  });

  it('lets the commissioner of several leagues choose one for a start that names no way to play, asking nothing of each league', async () => {
    primeLeagues([leagueRun('OFFICE'), leagueRun('FAMILY')]);

    renderStart('/start?sport=football&league=nfl&page=championship-weekend');

    expect(await screen.findByTestId('start-league-FAMILY')).toHaveAttribute('href', '/league/FAMILY');
    expect(getContestOfferingAtSlotMock).not.toHaveBeenCalled();
  });

  it('tells a commissioner whose only leagues are inactive to reactivate one or start a new one', async () => {
    primeLeagues([leagueRun('OFFICE', { status: LeagueStatus.INACTIVE })]);

    renderStart(SQUARES);

    const page = await screen.findByTestId('start-page');
    expect(page).toHaveTextContent('The leagues you run are inactive');
    expect(page).not.toHaveTextContent('Contests are started by a league\'s commissioner');
  });

  it.each([
    ['says the event page\'s link is copied', vi.fn().mockResolvedValue(undefined), 'Link copied'],
    ['shows the link to copy by hand when the browser refuses', vi.fn().mockRejectedValue(new Error('denied')), '/play/football/nfl/championship-weekend'],
  ])('Share with your commissioner %s', async (_what, writeText, words) => {
    primeLeagues([leagueRun('OFFICE')], LeagueRole.MEMBER);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    renderStart(SQUARES);
    fireEvent.click(await screen.findByTestId('start-share-with-commissioner'));

    expect(await screen.findByText(new RegExp(words))).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/play/football/nfl/championship-weekend`);
  });

  it('offers a member who runs no league their own league or the page to send their commissioner', async () => {
    primeLeagues([leagueRun('OFFICE')], LeagueRole.MEMBER);

    renderStart(SQUARES);

    const page = await screen.findByTestId('start-page');
    expect(within(page).getByRole('heading')).toHaveTextContent('Start your own league');
    expect(screen.getByTestId('start-new-league')).toBeInTheDocument();
    expect(screen.getByTestId('start-share-with-commissioner')).toHaveTextContent('Share with your commissioner');
    expect(screen.queryByTestId('create-league-modal')).not.toBeInTheDocument();
  });

  it('opens Create league at once for someone with no league, saying the contest comes next', async () => {
    primeLeagues([]);

    renderStart(SQUARES);

    expect(await screen.findByRole('dialog', { name: 'Create your league' })).toHaveAccessibleDescription(
      "Then you'll set up your Squares for Championship Weekend.",
    );
    expect(screen.queryByTestId('start-share-with-commissioner')).not.toBeInTheDocument();
  });

  it('says a setup no edition can take any more has started, and links back to the page', async () => {
    primeLeagues([leagueRun('OFFICE')]);

    renderStart('/start?sport=football&league=nfl&page=championship-weekend&template=template-gone');

    expect(await screen.findByTestId('start-offer-gone')).toHaveTextContent('This one has started');
  });

  it('says it could not tell what to start, with the way on to How to Play, when the link names no event', () => {
    renderStart('/start');

    expect(screen.getByTestId('start-not-found')).toHaveTextContent("We couldn't tell what to start");
    expect(screen.getByRole('link', { name: 'See every way to play' })).toHaveAttribute('href', '/how-to-play');
  });
});
