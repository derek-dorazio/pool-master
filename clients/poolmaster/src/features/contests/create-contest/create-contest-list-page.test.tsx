import { ContestType } from '@poolmaster/contract';
import { enumLabel } from '@poolmaster/contract/display-strings';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { buildPlanEntitlements } from '@/features/plans/test/fixtures';
import { sportLeagueFixture } from '@/features/root-admin/sport-test-fixtures';
import { everySportContestTypes } from '@/test/sport-play';
import type { ContestEventDto, ContestEventListResponse } from '@/lib/api';
import { CreateContestListPage } from './create-contest-list-page';

const { getLeagueByCodeMock, getLeagueFavoriteSportLeaguesMock, listContestEventsMock, listSportLeaguesMock } = vi.hoisted(() => ({
  getLeagueByCodeMock: vi.fn(),
  getLeagueFavoriteSportLeaguesMock: vi.fn(),
  listContestEventsMock: vi.fn(),
  listSportLeaguesMock: vi.fn(),
}));

bindApiMocks({
  getLeagueByCode: getLeagueByCodeMock,
  getLeagueFavoriteSportLeagues: getLeagueFavoriteSportLeaguesMock,
  listContestEvents: listContestEventsMock,
  listSportLeagues: listSportLeaguesMock,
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

/** Golf with two tours, football with one, in the platform's order, as the sport league list answers them. */
const SPORT_LEAGUES = [
  sportLeagueFixture({ id: PGA, sport: 'GOLF', name: 'PGA TOUR', urlSegment: 'pga-tour' }),
  sportLeagueFixture({ id: LPGA, sport: 'GOLF', name: 'LPGA Tour', urlSegment: 'lpga-tour' }),
  sportLeagueFixture({ id: NFL, sport: 'FOOTBALL', name: 'NFL', urlSegment: 'nfl' }),
];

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

/** The PGA TOUR's list as the API answers it: the Masters ready, the RBC Heritage coming soon. */
const PGA_EVENTS: ContestEventListResponse = {
  groups: [
    { group: 'READY', events: [eventFixture()] },
    { group: 'COMING_SOON', events: [eventFixture({ sportEventId: HERITAGE, name: 'RBC Heritage', startDate: '2099-04-16T12:00:00.000Z', contestTypes: [{ contestType: ContestType.TIERED, runningContestIds: [] }] })] },
  ],
};

function primeMocks({ preferredSport = null, preferredSportLeagueId = null }: { preferredSport?: string | null; preferredSportLeagueId?: string | null } = {}) {
  getLeagueByCodeMock.mockResolvedValue({
    data: {
      league: {
        id: 'league-1', leagueCode: 'BIGDAWGS', name: 'Big Dawgs', description: null, isActive: true, iconKey: 'TROPHY', memberCount: 2, activeContestCount: 0,
        createdAt: '2026-04-15T00:00:00.000Z', planEntitlements: buildPlanEntitlements(),
      },
      membership: { id: 'm-1', leagueId: 'league-1', userId: 'user-1', role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: '2026-04-15T00:00:00.000Z', createdAt: '2026-04-15T00:00:00.000Z', updatedAt: '2026-04-15T00:00:00.000Z' },
      squadMembership: null,
    },
  });
  listSportLeaguesMock.mockResolvedValue({ data: { sportLeagues: SPORT_LEAGUES, sports: everySportContestTypes() } });
  getLeagueFavoriteSportLeaguesMock.mockResolvedValue({ data: { favoriteSportLeagueIds: preferredSportLeagueId === null ? [] : [preferredSportLeagueId], sports: ['GOLF', 'FOOTBALL'], preferredSport, preferredSportLeagueId } });
  leagueReads.length = 0;
  listContestEventsMock.mockImplementation((options: { path: { sportLeagueId: string } }) => {
    leagueReads.push(options.path.sportLeagueId);
    return Promise.resolve({ data: options.path.sportLeagueId === PGA ? PGA_EVENTS : { groups: [] } });
  });
}

function Destination() {
  const location = useLocation();
  return <div data-testid="destination">{`${location.pathname}${location.search}`}</div>;
}

function renderListPage(path = '/league/BIGDAWGS/admin/contests/new') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
    for (const mock of [getLeagueByCodeMock, getLeagueFavoriteSportLeaguesMock, listContestEventsMock, listSportLeaguesMock]) mock.mockReset();
  });

  it('opens on the first sport league in the menu and lists its ready events, then those coming soon, in the order the API sends', async () => {
    renderListPage();

    const ready = await screen.findByTestId('create-contest-group-READY');
    const comingSoon = screen.getByTestId('create-contest-group-COMING_SOON');
    expect(ready).toHaveTextContent(enumLabel('ContestEventGroup', 'READY'));
    expect(within(ready).getByTestId(`create-contest-event-${MASTERS}`)).toHaveTextContent('Masters Tournament');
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

  it('reads the league chosen in the side menu and says when it has nothing ready or coming soon', async () => {
    renderListPage();
    await screen.findByTestId('create-contest-group-READY');

    fireEvent.click(screen.getByTestId('create-contest-leagues-column-golf-lpga-tour'));

    expect(await screen.findByTestId('create-contest-no-events')).toHaveTextContent('No LPGA Tour events are ready for contests or coming soon.');
    expect(leaguesRead()).toEqual([PGA, LPGA]);
  });

  it('opens on the favorite the API names when the link chooses none, reading only that league\'s list', async () => {
    primeMocks({ preferredSport: 'FOOTBALL', preferredSportLeagueId: NFL });
    renderListPage();

    expect(await screen.findByTestId('create-contest-no-events')).toHaveTextContent('No NFL events');
    expect(leaguesRead()).toEqual([NFL]);
  });

  it('opens on the favorite the API names, not its sport\'s first league, when that favorite is listed second', async () => {
    primeMocks({ preferredSport: 'GOLF', preferredSportLeagueId: LPGA });
    renderListPage();

    expect(await screen.findByTestId('create-contest-no-events')).toHaveTextContent('No LPGA Tour events');
    expect(leaguesRead()).toEqual([LPGA]);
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
    listContestEventsMock.mockResolvedValue({ data: { groups: [{ group: 'READY', events: [eventFixture({ contestTypes: [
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

  it('says the events could not load, with Retry, and lists them once Retry succeeds', async () => {
    listContestEventsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Down' } }, status: 500 });
    renderListPage();

    const error = await screen.findByTestId('create-contest-events-error');
    primeMocks();
    fireEvent.click(within(error).getByRole('button', { name: 'Retry' }));

    expect(await screen.findByTestId('create-contest-group-READY')).toBeInTheDocument();
  });
});
