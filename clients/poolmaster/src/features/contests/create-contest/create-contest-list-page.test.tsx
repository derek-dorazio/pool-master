import { ContestType } from '@poolmaster/contract';
import { enumLabel } from '@poolmaster/contract/display-strings';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseOption } from '@/test/choose-option';
import { bindApiMocks } from '@/test/msw-api';
import { buildPlanEntitlements } from '@/features/plans/test/fixtures';
import type { ContestEventDto, ContestEventListResponse, CreateContestMenuResponse } from '@/lib/api';
import { CreateContestListPage } from './create-contest-list-page';

const { getCreateContestMenuMock, getLeagueByCodeMock, listContestEventsMock } = vi.hoisted(() => ({
  getCreateContestMenuMock: vi.fn(),
  getLeagueByCodeMock: vi.fn(),
  listContestEventsMock: vi.fn(),
}));

bindApiMocks({
  getCreateContestMenu: getCreateContestMenuMock,
  getLeagueByCode: getLeagueByCodeMock,
  listContestEvents: listContestEventsMock,
});

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, isRootAdmin: false, user: { id: 'user-1', isRootAdmin: false }, clearSession: vi.fn() }),
}));

/** The sport league ids the event list was read for, in order, as its double records them. */
const leagueReads: string[] = [];
const PGA = '61000000-0000-4000-8000-000000000001';
const LPGA = '61000000-0000-4000-8000-000000000002';
const NFL = '61000000-0000-4000-8000-000000000003';
const MASTERS = '62000000-0000-4000-8000-000000000001';
const HERITAGE = '62000000-0000-4000-8000-000000000002';

const GOLF_LEAGUES = [
  { sportLeagueId: PGA, name: 'PGA TOUR', urlSegment: 'pga-tour', sportUrlSegment: 'golf' },
  { sportLeagueId: LPGA, name: 'LPGA Tour', urlSegment: 'lpga-tour', sportUrlSegment: 'golf' },
];
const NFL_LEAGUE = { sportLeagueId: NFL, name: 'NFL', urlSegment: 'nfl', sportUrlSegment: 'football' };

/**
 * The menu as the API answers it: golf with two tours, football with one, in the platform's order,
 * with `used` marked and the "Your leagues" group the API names (`yourLeagues`, in its order).
 */
function menuFixture({ used = [], yourLeagues = [], years = [] }: { used?: string[]; yourLeagues?: string[]; years?: CreateContestMenuResponse['years'] } = {}): CreateContestMenuResponse {
  const marked = (league: typeof NFL_LEAGUE) => ({ ...league, isUsed: used.includes(league.sportLeagueId) });
  const every = [...GOLF_LEAGUES, NFL_LEAGUE].map(marked);
  return {
    yourLeagues: yourLeagues.map((id) => every.find((league) => league.sportLeagueId === id) ?? marked(NFL_LEAGUE)),
    sports: [
      { sport: 'GOLF', name: 'Golf', urlSegment: 'golf', openingSportLeagueId: PGA, isUsed: GOLF_LEAGUES.some((league) => used.includes(league.sportLeagueId)), leagues: GOLF_LEAGUES.map(marked) },
      { sport: 'FOOTBALL', name: 'Football', urlSegment: 'football', openingSportLeagueId: NFL, isUsed: used.includes(NFL), leagues: [marked(NFL_LEAGUE)] },
    ],
    openingSportLeagueId: yourLeagues.at(0) ?? PGA,
    years,
  };
}

function eventFixture(overrides: Partial<ContestEventDto> = {}): ContestEventDto {
  return {
    sportEventId: MASTERS,
    name: 'Masters Tournament',
    weekName: null,
    startDate: '2099-04-09T12:00:00.000Z',
    contestTypes: [{ contestType: ContestType.TIERED, runningContestIds: [] }, { contestType: ContestType.BUDGET_PICK, runningContestIds: [] }],
    ...overrides,
  };
}

/** An answer with no time ahead to be read again at. */
const NOTHING_AHEAD = { answeredAt: '2026-04-15T00:00:00.000Z', checkAgainAt: null };

/** The PGA TOUR's list as the API answers it: the Masters ready, the RBC Heritage coming soon. */
const PGA_EVENTS: ContestEventListResponse = {
  ...NOTHING_AHEAD,
  groups: [
    { group: 'READY', events: [eventFixture()] },
    { group: 'COMING_SOON', events: [eventFixture({ sportEventId: HERITAGE, name: 'RBC Heritage', startDate: '2099-04-16T12:00:00.000Z', contestTypes: [{ contestType: ContestType.TIERED, runningContestIds: [] }] })] },
  ],
  comingSoonWithinWeeks: 4,
  nextLaterStartDate: null,
};

/** An empty list as the API answers it: its Coming soon window, and the next later event's start if one is known. */
function emptyEvents(nextLaterStartDate: string | null = null): ContestEventListResponse {
  return { ...NOTHING_AHEAD, groups: [], comingSoonWithinWeeks: 4, nextLaterStartDate };
}

function primeMocks({ menu = menuFixture(), sportLeaguesPerYear = null }: { menu?: CreateContestMenuResponse; sportLeaguesPerYear?: number | null } = {}) {
  getLeagueByCodeMock.mockResolvedValue({
    data: {
      league: {
        id: 'league-1', leagueCode: 'BIGDAWGS', name: 'Big Dawgs', description: null, isActive: true, iconKey: 'TROPHY',
        createdAt: '2026-04-15T00:00:00.000Z', planEntitlements: buildPlanEntitlements({ caps: { ENTRIES_PER_CONTEST: null, SPORTS_LEAGUES_PER_YEAR: sportLeaguesPerYear } }),
      },
      membership: { id: 'm-1', leagueId: 'league-1', userId: 'user-1', role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: '2026-04-15T00:00:00.000Z', createdAt: '2026-04-15T00:00:00.000Z', updatedAt: '2026-04-15T00:00:00.000Z' },
      squadMembership: null,
    },
  });
  getCreateContestMenuMock.mockResolvedValue({ data: menu });
  leagueReads.length = 0;
  listContestEventsMock.mockImplementation((options: { path: { sportLeagueId: string } }) => {
    leagueReads.push(options.path.sportLeagueId);
    return Promise.resolve({ data: options.path.sportLeagueId === PGA ? PGA_EVENTS : emptyEvents() });
  });
}

function Destination() {
  const location = useLocation();
  return <div data-testid="destination">{`${location.pathname}${location.search}`}</div>;
}

/** A phone's picker of every league, in place of the column. */
const leaguePicker = () => screen.getByTestId('create-contest-leagues-picker');

function renderListPage(path = '/league/BIGDAWGS/admin/contests/new') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<CreateContestListPage />} path="/league/:leagueCode/admin/contests/new" />
          <Route element={<Destination />} path="/league/:leagueCode/admin/contests/*" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The sport league ids the event list was read for, in order. */
function leaguesRead() {
  return [...leagueReads];
}

describe('Commissioner tools › Contests › Create contest › the event list', () => {
  beforeEach(() => primeMocks());
  afterEach(() => {
    for (const mock of [getCreateContestMenuMock, getLeagueByCodeMock, listContestEventsMock]) mock.mockReset();
  });

  it('opens on the first sport league in the menu and lists its ready events, then those coming soon, in the order the API sends', async () => {
    renderListPage();

    const ready = await screen.findByTestId('create-contest-group-READY');
    const comingSoon = screen.getByTestId('create-contest-group-COMING_SOON');
    expect(ready).toHaveTextContent(enumLabel('ContestEventGroup', 'READY'));
    expect(within(ready).getByTestId(`create-contest-event-${MASTERS}`)).toHaveTextContent(/Masters Tournament.*4\/9\/2099 · In \d+ weeks/);
    expect(within(comingSoon).getByTestId(`create-contest-event-${HERITAGE}`)).toHaveTextContent('RBC Heritage');
    expect(ready.compareDocumentPosition(comingSoon) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(leaguesRead()).toEqual([PGA]);
    expect(listContestEventsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', sportLeagueId: PGA } }));
  });

  it('shows every active sport and league in the side menu, whatever the league\'s plan, with the shown league marked', async () => {
    renderListPage();

    const column = await screen.findByTestId('create-contest-leagues-column');
    expect(within(column).getByTestId('create-contest-leagues-column-golf-pga-tour')).toHaveAttribute('aria-current', 'page');
    expect(within(column).getByTestId('create-contest-leagues-column-golf-lpga-tour')).toBeInTheDocument();
    expect(within(column).getByTestId('create-contest-leagues-column-football')).toBeInTheDocument();
    expect(within(column).queryByTestId('create-contest-leagues-column-all')).not.toBeInTheDocument();
  });

  it('reads the league chosen in the side menu and says when it has nothing ready or starting within the window the API sends, naming no next event when none is known', async () => {
    renderListPage();
    await screen.findByTestId('create-contest-group-READY');

    fireEvent.click(screen.getByTestId('create-contest-leagues-column-golf-lpga-tour'));

    const empty = await screen.findByTestId('create-contest-no-events');
    expect(empty).toHaveTextContent('No LPGA Tour events are ready for contests or start in the next 4 weeks.');
    expect(empty).toHaveTextContent('An event shows here 4 weeks before it starts');
    expect(screen.queryByTestId('create-contest-next-event')).not.toBeInTheDocument();
    expect(leaguesRead()).toEqual([PGA, LPGA]);
  });

  it('names the next event\'s date from the list\'s own answer when nothing is ready or coming soon, reading nothing more', async () => {
    listContestEventsMock.mockImplementation((options: { path: { sportLeagueId: string } }) => {
      leagueReads.push(options.path.sportLeagueId);
      return Promise.resolve({ data: options.path.sportLeagueId === PGA ? PGA_EVENTS : emptyEvents('2099-06-11T12:00:00.000Z') });
    });
    renderListPage();
    await screen.findByTestId('create-contest-group-READY');

    fireEvent.click(screen.getByTestId('create-contest-leagues-column-golf-lpga-tour'));

    expect(await screen.findByTestId('create-contest-next-event')).toHaveTextContent(/The next LPGA Tour event is scheduled for .*2099/);
    expect(leaguesRead()).toEqual([PGA, LPGA]);
  });

  it('opens on the first of "Your leagues" the API names when the link chooses none, reading only that league\'s list', async () => {
    primeMocks({ menu: menuFixture({ yourLeagues: [NFL] }) });
    renderListPage();

    expect(await screen.findByTestId('create-contest-no-events')).toHaveTextContent('No NFL events');
    expect(leaguesRead()).toEqual([NFL]);
  });

  it('opens on the league the API names, not its sport\'s first league, when that league is listed second', async () => {
    primeMocks({ menu: menuFixture({ yourLeagues: [LPGA] }) });
    renderListPage();

    expect(await screen.findByTestId('create-contest-no-events')).toHaveTextContent('No LPGA Tour events');
    expect(leaguesRead()).toEqual([LPGA]);
  });

  it('lists "Your leagues" first in the order the API gives, each linking to its league, with the used ones marked', async () => {
    primeMocks({ menu: menuFixture({ used: [NFL], yourLeagues: [NFL, LPGA] }) });
    renderListPage();

    const column = await screen.findByTestId('create-contest-leagues-column');
    const nfl = within(column).getByTestId('create-contest-leagues-column-pinned-football-nfl');
    const lpga = within(column).getByTestId('create-contest-leagues-column-pinned-golf-lpga-tour');
    expect(within(column).getByTestId('create-contest-leagues-column-pinned')).toHaveTextContent('Your leagues');
    expect(nfl).toHaveAttribute('href', expect.stringMatching(/\?sport=football&league=nfl$/));
    expect(lpga).toHaveAttribute('href', expect.stringMatching(/\?sport=golf&league=lpga-tour$/));
    expect(nfl.compareDocumentPosition(lpga) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(nfl).getByTestId('create-contest-leagues-column-pinned-football-nfl-mark')).toHaveAttribute('title', 'Has a contest counted by your plan');
    expect(within(lpga).queryByTestId('create-contest-leagues-column-pinned-golf-lpga-tour-mark')).not.toBeInTheDocument();
    // On a phone the group is the first of the picker, each used league saying so in words.
    const [first] = within(leaguePicker()).getAllByRole('group');
    expect(first).toHaveAccessibleName('Your leagues');
    expect(within(first).getAllByRole('option').map((option) => option.textContent)).toEqual(['NFL, in use', 'LPGA Tour']);
  });

  it('shows the league it opens on as chosen in "Your leagues" on a phone', async () => {
    primeMocks({ menu: menuFixture({ yourLeagues: [LPGA, NFL] }) });
    renderListPage();

    expect(await screen.findByTestId('create-contest-leagues-picker')).toHaveDisplayValue('LPGA Tour');
    expect(within(within(leaguePicker()).getByRole('group', { name: 'Your leagues' })).getByRole<HTMLOptionElement>('option', { name: 'LPGA Tour' }).selected).toBe(true);
  });

  it('opens another league on a phone when it is chosen in the picker, with no line for a whole sport since the page shows one league at a time', async () => {
    primeMocks({ menu: menuFixture({ yourLeagues: [LPGA] }) });
    renderListPage();

    await screen.findByTestId('create-contest-leagues-picker');
    expect(within(leaguePicker()).queryByRole('option', { name: /^All / })).not.toBeInTheDocument();
    chooseOption(leaguePicker(), 'NFL');

    expect(leaguePicker()).toHaveDisplayValue('NFL');
    await waitFor(() => expect(leaguesRead()).toContain(NFL));
  });

  it('shows no "Your leagues" group when the API names none', async () => {
    renderListPage();

    const column = await screen.findByTestId('create-contest-leagues-column');
    expect(within(column).queryByTestId('create-contest-leagues-column-pinned')).not.toBeInTheDocument();
  });

  it('marks the sports and leagues the API marks used, in the full menu, and only those', async () => {
    primeMocks({ menu: menuFixture({ used: [LPGA] }) });
    renderListPage(`/league/BIGDAWGS/admin/contests/new?sport=golf&league=lpga-tour`);

    const column = await screen.findByTestId('create-contest-leagues-column');
    expect(within(column).getByTestId('create-contest-leagues-column-golf-mark')).toBeInTheDocument();
    expect(within(column).getByTestId('create-contest-leagues-column-golf-lpga-tour-mark')).toBeInTheDocument();
    expect(within(column).queryByTestId('create-contest-leagues-column-golf-pga-tour-mark')).not.toBeInTheDocument();
    expect(within(column).queryByTestId('create-contest-leagues-column-football-mark')).not.toBeInTheDocument();
    expect(leaguePicker()).toHaveDisplayValue('LPGA Tour, in use');
  });

  it('says each open year\'s sports leagues used against the plan\'s cap, as the API counts them', async () => {
    primeMocks({ menu: menuFixture({ used: [NFL, LPGA], years: [{ championshipYear: 2026, sportLeagueIds: [NFL, LPGA] }] }), sportLeaguesPerYear: 30 });
    renderListPage();

    expect(await screen.findByTestId('create-contest-sport-leagues-used-2026')).toHaveTextContent('Sports leagues in 2026: 2 of 30.');
    expect(screen.getByTestId('create-contest-leagues-column-football-mark')).toBeInTheDocument();
    expect(screen.getByTestId('create-contest-leagues-column-golf-lpga-tour-mark')).toBeInTheDocument();
  });

  it('says nothing of sports leagues used on a plan without that cap', async () => {
    primeMocks({ menu: menuFixture({ used: [NFL], years: [{ championshipYear: 2026, sportLeagueIds: [NFL] }] }) });
    renderListPage();

    await screen.findByTestId('create-contest-leagues-column');
    expect(screen.queryByTestId('create-contest-sport-leagues-used')).not.toBeInTheDocument();
  });

  it('opens on the sport league a contest types link names', async () => {
    renderListPage(`/league/BIGDAWGS/admin/contests/new?sportLeague=${LPGA}`);

    expect(await screen.findByTestId('create-contest-no-events')).toHaveTextContent('No LPGA Tour events');
    expect(leaguesRead()).toEqual([LPGA]);
  });

  it('opens an event\'s Set up page with no format from the event, and on a format from its picture', async () => {
    renderListPage();

    const masters = await screen.findByTestId(`create-contest-event-${MASTERS}`);
    expect(within(masters).getByTestId(`create-contest-event-${MASTERS}-set-up`)).toHaveAttribute('href', `/league/BIGDAWGS/admin/contests/new/${MASTERS}`);
    const budget = within(masters).getByTestId(`create-contest-event-${MASTERS}-BUDGET_PICK`);
    expect(budget).toHaveAttribute('href', `/league/BIGDAWGS/admin/contests/new/${MASTERS}?format=BUDGET_PICK`);
    expect(budget).toHaveAccessibleName('Set up a Budget contest on Masters Tournament');

    fireEvent.click(budget);

    expect(await screen.findByTestId('destination')).toHaveTextContent(`/league/BIGDAWGS/admin/contests/new/${MASTERS}?format=BUDGET_PICK`);
  });

  it('carries a contest types link\'s template to the Set up page each event opens', async () => {
    renderListPage('/league/BIGDAWGS/admin/contests/new?template=11111111-1111-4111-8111-111111111111');

    const masters = await screen.findByTestId(`create-contest-event-${MASTERS}`);
    expect(within(masters).getByTestId(`create-contest-event-${MASTERS}-set-up`)).toHaveAttribute('href', `/league/BIGDAWGS/admin/contests/new/${MASTERS}?template=11111111-1111-4111-8111-111111111111`);
  });

  it('marks a contest type the league already runs on the event and links it to that contest, or to the Contests list when it runs more than one', async () => {
    listContestEventsMock.mockResolvedValue({ data: { ...NOTHING_AHEAD, groups: [{ group: 'READY', events: [eventFixture({ contestTypes: [
      { contestType: ContestType.TIERED, runningContestIds: ['contest-1'] },
      { contestType: ContestType.BUDGET_PICK, runningContestIds: ['contest-2', 'contest-3'] },
      { contestType: ContestType.RANDOM_DRAW, runningContestIds: [] },
    ] })] }] } });
    renderListPage();

    const tiered = await screen.findByTestId(`create-contest-event-${MASTERS}-TIERED`);
    expect(tiered).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/contest-1');
    expect(tiered).toHaveAccessibleName('Tiered contest already running on Masters Tournament');
    expect(screen.getByTestId(`create-contest-event-${MASTERS}-TIERED-running`)).toBeInTheDocument();
    expect(screen.getByTestId(`create-contest-event-${MASTERS}-BUDGET_PICK`)).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests');
    expect(screen.queryByTestId(`create-contest-event-${MASTERS}-RANDOM_DRAW-running`)).not.toBeInTheDocument();
  });

  it('sends an older link naming an event straight to that event\'s Set up page, keeping its template and slot', async () => {
    renderListPage(`/league/BIGDAWGS/admin/contests/new?template=11111111-1111-4111-8111-111111111111&event=${MASTERS}&slot=slot-1`);

    expect(await screen.findByTestId('destination')).toHaveTextContent(`/league/BIGDAWGS/admin/contests/new/${MASTERS}?template=11111111-1111-4111-8111-111111111111&slot=slot-1`);
    expect(listContestEventsMock).not.toHaveBeenCalled();
  });

  it('reads the events again when the API says to, so one the league can now set up is listed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      listContestEventsMock.mockResolvedValue({ data: { ...emptyEvents(), answeredAt: '2026-04-01T12:00:00.000Z', checkAgainAt: '2026-04-01T12:01:00.000Z' } });
      renderListPage();
      await waitFor(() => expect(listContestEventsMock).toHaveBeenCalled());
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(screen.queryByTestId('create-contest-group-READY')).not.toBeInTheDocument();

      primeMocks();
      await act(() => vi.advanceTimersByTimeAsync(61_000));
      expect(await screen.findByTestId('create-contest-group-READY')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says the events could not load, with Try again, and lists them once Try again succeeds', async () => {
    listContestEventsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });
    renderListPage();

    const error = await screen.findByTestId('create-contest-events-error');
    primeMocks();
    fireEvent.click(within(error).getByRole('button', { name: 'Try again' }));

    expect(await screen.findByTestId('create-contest-group-READY')).toBeInTheDocument();
  });
});
