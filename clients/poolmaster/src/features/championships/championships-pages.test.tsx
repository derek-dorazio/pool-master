import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import { PlanFeature } from '@poolmaster/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { ShellNavigation } from '@/features/app-shell/navigation/shell-navigation';
import { AuthProvider } from '@/features/auth/auth-provider';
import {
  apiSuccess,
  buildCurrentUser,
  buildLeague,
  buildLeagueMembership,
  buildLeagueSquadMember,
  getLeagueByCodeData,
} from '@/features/leagues/test/fixtures';
import { buildPlanEntitlements } from '@/features/plans/test/fixtures';
import { AllYearsPage } from './all-years-page';
import { ChampionshipPage } from './championship-page';
import { ChampionshipsRedirect } from './championships-redirect';
import { CupSquadPointsPage } from './cup-squad-points-page';
import { PointsRaceOldLinkRedirect, PointsRacePage } from './points-race-page';
import { TrophyCasePage } from './trophy-case-page';
import {
  buildChampionshipCalendar,
  buildChampionshipStanding,
  buildContestResult,
  buildCup,
  buildCupContest,
  buildCupStanding,
  buildChampionshipProfiles,
  buildRunningChampionship,
  buildRunningCup,
  buildRunningCupProjection,
} from './test/fixtures';

const { getChampionshipCalendarMock, getChampionshipMock, getCurrentChampionshipYearMock, getHistorySummaryMock, getCupProjectionMock, getCupSquadPointsMock, getCurrentUserMock, getLeagueByCodeMock, listChampionshipProfilesMock, listYearContestsMock, listCupsMock, listPerpetualTrophiesMock, listRecordsMock, listSquadCountedContestsMock, refreshTokenMock } = vi.hoisted(() => ({
  getChampionshipCalendarMock: vi.fn(),
  getCurrentChampionshipYearMock: vi.fn(),
  getChampionshipMock: vi.fn(),
  getHistorySummaryMock: vi.fn(),
  getCupProjectionMock: vi.fn(),
  getCupSquadPointsMock: vi.fn(),
  getCurrentUserMock: vi.fn(),
  getLeagueByCodeMock: vi.fn(),
  listChampionshipProfilesMock: vi.fn(),
  listYearContestsMock: vi.fn(),
  listCupsMock: vi.fn(),
  listPerpetualTrophiesMock: vi.fn(),
  listRecordsMock: vi.fn(),
  listSquadCountedContestsMock: vi.fn(),
  refreshTokenMock: vi.fn(),
}));

bindApiMocks({
  getChampionship: getChampionshipMock,
  getChampionshipCalendar: getChampionshipCalendarMock,
  getCurrentChampionshipYear: getCurrentChampionshipYearMock,
  getHistorySummary: getHistorySummaryMock,
  getCupProjection: getCupProjectionMock,
  getCupSquadPoints: getCupSquadPointsMock,
  getLeagueByCode: getLeagueByCodeMock,
  getUser: getCurrentUserMock,
  listChampionshipProfiles: listChampionshipProfilesMock,
  listYearContests: listYearContestsMock,
  listCups: listCupsMock,
  listPerpetualTrophies: listPerpetualTrophiesMock,
  listRecords: listRecordsMock,
  listSquadCountedContests: listSquadCountedContestsMock,
  refreshToken: refreshTokenMock,
});

const NOW = new Date('2026-09-01T12:00:00.000Z');

function LocationProbe() {
  const navigate = useNavigate();
  return (
    <>
      <div data-testid="location">{useLocation().pathname}</div>
      <button data-testid="browser-back" onClick={() => void navigate(-1)} type="button" />
    </>
  );
}

/** `from` is the page the member was on before, for a test that goes Back. */
function renderChampionships(path: string, from?: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={from ? [from, path] : [path]}>
          <LocationProbe />
          {/* The app shell draws the Championships views over every page (#4309). */}
          <ShellNavigation />
          <Routes>
            <Route element={<ChampionshipsRedirect />} path="/league/:leagueCode/championships" />
            <Route element={<ChampionshipPage />} path="/league/:leagueCode/championships/:year" />
            <Route element={<TrophyCasePage />} path="/league/:leagueCode/championships/:year/trophies" />
            <Route element={<PointsRacePage />} path="/league/:leagueCode/championships/:year/race" />
            <Route element={<PointsRacePage />} path="/league/:leagueCode/championships/:year/race/cups/:cupId" />
            <Route element={<CupSquadPointsPage />} path="/league/:leagueCode/championships/:year/race/cups/:cupId/squads/:squadId" />
            <Route element={<PointsRaceOldLinkRedirect />} path="/league/:leagueCode/championships/:year/race/:sportLeagueId" />
            <Route element={<PointsRaceOldLinkRedirect />} path="/league/:leagueCode/championships/:year/race/:sportLeagueId/squads/:squadId" />
            <Route element={<div data-testid="leaderboard" />} path="/league/:leagueCode/contests/:contestId" />
            <Route element={<AllYearsPage />} path="/league/:leagueCode/history" />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

function primeViewer(
  cups = [buildRunningCup()],
  championship = buildRunningChampionship(),
  role: 'MEMBER' | 'COMMISSIONER' = 'MEMBER',
  features: PlanFeature[] = Object.values(PlanFeature),
  switchedOff: PlanFeature[] = [],
) {
  getCurrentUserMock.mockResolvedValue(apiSuccess({ user: buildCurrentUser() }));
  refreshTokenMock.mockResolvedValue({ data: null });
  getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(
    buildLeague({ planEntitlements: buildPlanEntitlements({ features, switchedOff }) }),
    { membership: buildLeagueMembership({ role }), squadMembership: buildLeagueSquadMember() },
  )));
  listCupsMock.mockResolvedValue(apiSuccess({ cups }));
  getCupProjectionMock.mockResolvedValue(apiSuccess({ projection: buildRunningCupProjection() }));
  getChampionshipCalendarMock.mockResolvedValue(apiSuccess(buildChampionshipCalendar()));
  getCurrentChampionshipYearMock.mockResolvedValue(apiSuccess({ currentYear: 2026 }));
  listChampionshipProfilesMock.mockResolvedValue(apiSuccess(buildChampionshipProfiles()));
  getChampionshipMock.mockResolvedValue(apiSuccess({ championship }));
  listYearContestsMock.mockResolvedValue(apiSuccess({ contests: YEAR_CONTESTS }));
  listRecordsMock.mockResolvedValue(apiSuccess({ records: [] }));
  listPerpetualTrophiesMock.mockResolvedValue(apiSuccess({ trophies: [] }));
}

/** The year's final contests, newest first: a counted one, a not-counted one, one rained out. */
const YEAR_CONTESTS = [
  buildContestResult({ contestId: 'contest-3', name: 'Rained Out Open', completedAt: '2026-07-20T22:00:00.000Z', count: 'NO_RESULT', rankedEntryCount: 0, winners: [] }),
  buildContestResult({ contestId: 'contest-2', name: 'Fun Squares', sportLeagueName: 'NFL', completedAt: '2026-05-17T22:00:00.000Z', count: 'NOT_COUNTED', rankedEntryCount: 1 }),
  buildContestResult(),
];

const NFL_CUP = buildCup({
  id: 'cup-nfl',
  sportLeagueId: 'sport-league-nfl',
  sportLeagueName: 'NFL',
  name: '2026 NFL Cup',
  standings: [buildCupStanding({ points: 2000, wins: 2, contestsCounted: 2, pointsAfter: [1000, 2000], podiumPlace: 'FIRST' })],
  contests: [
    buildCupContest({ contestId: 'nfl-1', winners: [{ squadId: 'team-1', squadName: 'Casey Crushers' }] }),
    buildCupContest({ contestId: 'nfl-2', winners: [{ squadId: 'team-1', squadName: 'Casey Crushers' }] }),
  ],
});

/** The NFL cup once crowned: the viewer's Casey Crushers champions, Birdie Bandits runners-up. One contest it counted has since been deleted. */
const CROWNED_NFL_CUP = buildCup({
  ...NFL_CUP,
  status: 'CROWNED',
  crownedAt: '2026-02-12T15:00:00.000Z',
  isOver: true,
  standings: [
    buildCupStanding({ points: 2000, wins: 2, contestsCounted: 2, pointsAfter: [1000, 2000], trophy: 'CHAMPION', podiumPlace: 'FIRST' }),
    buildCupStanding({ squadId: 'team-2', squadName: 'Birdie Bandits', position: 2, displayPosition: '2', points: 1600, pointsAfter: [800, 1600], trophy: 'RUNNER_UP', podiumPlace: 'SECOND' }),
  ],
  contests: [...NFL_CUP.contests, buildCupContest({ id: 'saved-pro-bowl', contestId: null, name: 'Pro Bowl Picks', winners: [{ squadId: 'team-1', squadName: 'Casey Crushers' }] })],
});

/** Last season's PGA Tour cup: every contest final, not yet crowned. */
const PAST_PGA_CUP = buildCup({
  ...buildRunningCup(),
  championshipYear: 2025,
  name: '2025 PGA Tour Cup',
  isOver: true,
  expectedCrowningAt: null,
  expectedCrowningDay: null,
  expectedCrowningEvent: null,
  contests: buildRunningCup().contests.filter((contest) => contest.count === 'COUNTED'),
});

/** Last season's NFL cup, its playoffs still live in the new year. */
const PAST_NFL_CUP_STILL_LIVE = buildCup({
  ...NFL_CUP,
  championshipYear: 2025,
  name: '2025 NFL Cup',
  contests: [...NFL_CUP.contests, buildCupContest({ contestId: 'nfl-3', name: 'Playoff Picks', count: 'LIVE', completedAt: null })],
  nextContestToCount: { id: 'nfl-3', name: 'Playoff Picks', count: 'LIVE', firstEventStartsAt: '2026-01-10T18:00:00.000Z' },
});

/** A cup with one counted contest, which the API shows. */
const NBA_CUP = buildCup({
  id: 'cup-nba',
  sportLeagueId: 'sport-league-nba',
  sportLeagueName: 'NBA',
  name: '2026 NBA Cup',
  standings: [buildCupStanding({ points: 1000, wins: 1, contestsCounted: 1, pointsAfter: [1000], podiumPlace: 'FIRST' })],
  contests: [buildCupContest({ contestId: 'nba-1', winners: [{ squadId: 'team-1', squadName: 'Casey Crushers' }] })],
});

/** A cup whose only contest is still live, which the API does not show yet. */
const NHL_CUP = buildCup({
  isShown: false,
  id: 'cup-nhl',
  sportLeagueId: 'sport-league-nhl',
  sportLeagueName: 'NHL',
  name: '2026 NHL Cup',
  standings: [buildCupStanding()],
  contests: [buildCupContest({ contestId: 'nhl-1', count: 'LIVE', completedAt: null })],
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  for (const mock of [getChampionshipCalendarMock, getChampionshipMock, getCurrentChampionshipYearMock, getHistorySummaryMock, getCupProjectionMock, getCupSquadPointsMock, getCurrentUserMock, getLeagueByCodeMock, listChampionshipProfilesMock, listCupsMock, listPerpetualTrophiesMock, listRecordsMock, refreshTokenMock]) {
    mock.mockReset();
  }
});

describe('Championships', () => {
  it('opens the current year\'s Championship from the menu link, titled as the year\'s race', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships');

    expect(await screen.findByRole('heading', { name: '2026 Championship Race' })).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/league\/BIGDAWGS\/championships\/2026$/);
    expect(await screen.findByTestId('championship-summary')).toBeInTheDocument();
    expect(getChampionshipMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', year: '2026' } }));
  });

  it('titles a year that is over as its championships', async () => {
    primeViewer([]);

    renderChampionships('/league/BIGDAWGS/championships/2025/trophies');

    expect(await screen.findByRole('heading', { name: '2025 Championships' })).toBeInTheDocument();
  });

  it('offers the years the calendar offers, as it lists them, marks the open ones Open, and moves the tab shown to the year chosen', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    const picker = await screen.findByRole('combobox', { name: 'Season' });
    await waitFor(() => expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['2026 · Open', '2025', '2024']));
    fireEvent.change(picker, { target: { value: '2025' } });

    expect(screen.getByTestId('location')).toHaveTextContent(/^\/league\/BIGDAWGS\/championships\/2025\/trophies$/);
    expect(await screen.findByRole('heading', { name: '2025 Championships' })).toBeInTheDocument();
  });

  it('moves the Championship to the year chosen, leaving behind what narrowed the last year\'s contests', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026?squad=team-2&place=1');
    fireEvent.change(await screen.findByRole('combobox', { name: 'Season' }), { target: { value: '2025' } });

    expect(await screen.findByRole('heading', { name: '2025 Championships' })).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/league\/BIGDAWGS\/championships\/2025$/);
    expect(await screen.findByTestId('championship-contests-heading')).toHaveTextContent(/^Contests in/);
  });

  it('sends the Championship of a year that is not a year to the current one', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/latest');

    expect(await screen.findByRole('heading', { name: '2026 Championship Race' })).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/league\/BIGDAWGS\/championships\/2026$/);
  });

  it('says the league\'s years could not load on the Championship, and opens it when they are asked for again', async () => {
    primeViewer();
    getChampionshipCalendarMock.mockResolvedValueOnce({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } } });

    renderChampionships('/league/BIGDAWGS/championships/2026');

    expect(await screen.findByTestId('championship-page-error')).toHaveTextContent("We couldn't load the league's championship years.");
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: '2026 Championship Race' })).toBeInTheDocument();
  });

  it('takes the Points race to the chosen year\'s first cup, since the same sports league may have none then', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga');

    const picker = await screen.findByRole('combobox', { name: 'Season' });
    // The years arrive with the calendar; 2024 can only be chosen once it is offered.
    await within(picker).findByRole('option', { name: '2024' });
    fireEvent.change(picker, { target: { value: '2024' } });

    expect(screen.getByTestId('location')).toHaveTextContent(/^\/league\/BIGDAWGS\/championships\/2024\/race/);
    expect(screen.getByTestId('location')).not.toHaveTextContent('sport-league-pga');
  });

  it('says the league\'s years could not load on the Points race, and opens it when they are asked for again', async () => {
    primeViewer();
    getChampionshipCalendarMock.mockResolvedValueOnce({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } } });

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga');

    expect(await screen.findByTestId('points-race-error')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: '2026 Championship Race' })).toBeInTheDocument();
  });

  it('sends the Points race of a year that is not a year to the current year\'s Championship', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/latest/race');

    expect(await screen.findByRole('heading', { name: '2026 Championship Race' })).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/league\/BIGDAWGS\/championships\/2026$/);
  });

  it('leads back to Welcome from the menu link\'s address in a league that is not there, rather than loading for ever', async () => {
    primeViewer();
    getLeagueByCodeMock.mockResolvedValue({
      error: { error: { code: 'LEAGUE_NOT_FOUND', kind: 'NOT_FOUND', message: 'Not found' } },
      response: { status: 404 },
    });

    renderChampionships('/league/NOSUCH/championships');

    expect(await screen.findByTestId('championships-not-found-back')).toHaveAttribute('href', '/welcome');
  });

  it('goes Back to the page before Championships, not to the address with no year that opened the current one', async () => {
    primeViewer();
    renderChampionships('/league/BIGDAWGS/championships', '/league/BIGDAWGS/history');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/league\/BIGDAWGS\/championships\/2026$/));

    fireEvent.click(screen.getByTestId('browser-back'));

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/league\/BIGDAWGS\/history$/));
  });

  it('opens All years from the menu link for a league with no championship year at all', async () => {
    primeViewer();
    getChampionshipCalendarMock.mockResolvedValue(apiSuccess({ ...buildChampionshipCalendar(), currentYear: null }));

    renderChampionships('/league/BIGDAWGS/championships');

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/league\/BIGDAWGS\/history$/));
  });

  it('sends a year that is not a year back to the current one', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/latest/trophies');

    expect(await screen.findByRole('heading', { name: '2026 Championship Race' })).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/league\/BIGDAWGS\/championships\/2026$/);
  });
});

describe('Championships › Championship', () => {
  it('names who leads the running year and by how much, with the contests still to count, and no winners yet', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026');

    const summary = await screen.findByTestId('championship-summary');
    expect(summary).toHaveTextContent('2026 Big Dawgs Cup');
    expect(summary).toHaveTextContent('Birdie Bandits leads by 15 points with 2 contests to go.');
    expect(summary).toHaveTextContent('2026 closes after Tour Championship (8/30/2026).');
    expect(screen.queryByTestId('championship-winners')).not.toBeInTheDocument();
  });

  it('presents the champion and their points once the year is over, with 2nd, 3rd and the viewer\'s own finish, and no line on who leads', async () => {
    primeViewer([], buildRunningChampionship({ year: 2025, name: '2025 Big Dawgs Cup', isOver: true, contestsToGo: 0 }));

    renderChampionships('/league/BIGDAWGS/championships/2025');

    const winner = await screen.findByTestId('championship-winners-winner');
    expect(winner).toHaveTextContent('Champion');
    expect(winner).toHaveTextContent('Birdie Bandits');
    expect(winner).toHaveTextContent('245 points');
    expect(screen.getByTestId('championship-winners-silver')).toHaveTextContent('Casey Crushers');
    expect(screen.getByTestId('championship-winners-bronze')).toHaveTextContent('Fore Play');
    expect(screen.getByTestId('championship-winners-yours')).toHaveTextContent('You finished 2nd of 3');
    expect(screen.getByTestId('championship-summary')).toHaveTextContent('2025 Big Dawgs Cup');
    expect(screen.getByTestId('championship-summary')).not.toHaveTextContent(/leads|closes/);
  });

  it('reads the league\'s scoring profiles for a running year and not for a year that is over, which keeps its own points', async () => {
    primeViewer();
    const { unmount } = renderChampionships('/league/BIGDAWGS/championships/2026');
    await screen.findByTestId('championship-standings');
    await waitFor(() => expect(listChampionshipProfilesMock).toHaveBeenCalled());
    unmount();
    listChampionshipProfilesMock.mockClear();
    getChampionshipMock.mockResolvedValue(apiSuccess({ championship: buildRunningChampionship({ year: 2025, isOver: true, contestsToGo: 0 }) }));

    renderChampionships('/league/BIGDAWGS/championships/2025');

    await screen.findByTestId('championship-standings');
    expect(listChampionshipProfilesMock).not.toHaveBeenCalled();
  });

  it('counts each squad\'s finishes under the place they were finished in', async () => {
    primeViewer([], buildRunningChampionship({ standings: [
      buildChampionshipStanding({ squadId: 'team-1', squadName: 'Casey Crushers', finishes: [4, 3, 2, 0, 0, 0, 0, 0, 0, 1], played: 10 }),
    ] }));

    renderChampionships('/league/BIGDAWGS/championships/2026');

    await screen.findByTestId('championship-standings');
    const shown = [1, 2, 3, 4, 10].map((place) => screen.getByTestId(`championship-standings-finish-${place}-team-1`).textContent);
    expect(shown).toEqual(['4', '3', '2', expect.stringContaining('None'), '1']);
    expect(screen.getByTestId('championship-standings-played-team-1')).toHaveTextContent('10');
  });

  it('names squads tied for 1st as champions together, with no 2nd place, which nobody holds', async () => {
    primeViewer([], buildRunningChampionship({
      isOver: true,
      contestsToGo: 0,
      standings: [
        buildChampionshipStanding({ squadId: 'team-2', squadName: 'Birdie Bandits', position: 1, tied: true, displayPosition: 'T1', points: 1800, podiumPlace: 'FIRST' }),
        buildChampionshipStanding({ squadId: 'team-1', squadName: 'Casey Crushers', position: 1, tied: true, displayPosition: 'T1', points: 1800, podiumPlace: 'FIRST' }),
        buildChampionshipStanding({ squadId: 'team-3', squadName: 'Fore Play', position: 3, displayPosition: '3', points: 900, podiumPlace: 'THIRD' }),
      ],
    }));

    renderChampionships('/league/BIGDAWGS/championships/2026');

    const winners = await screen.findByTestId('championship-winners-winner');
    expect(winners).toHaveTextContent('Birdie Bandits');
    expect(winners).toHaveTextContent('Casey Crushers');
    expect(screen.queryByTestId('championship-winners-silver')).not.toBeInTheDocument();
    expect(screen.getByTestId('championship-winners-bronze')).toHaveTextContent('Fore Play');
  });

  it('says a year that ended with nothing counted had no contest, and names no winner', async () => {
    primeViewer([], buildRunningChampionship({ year: 2025, isOver: true, contestsCounted: 0, contestsToGo: 0, standings: [buildChampionshipStanding()] }));

    renderChampionships('/league/BIGDAWGS/championships/2025');

    expect(await screen.findByTestId('championship-summary')).toHaveTextContent('No contest counted in 2025.');
    expect(screen.queryByTestId('championship-winners')).not.toBeInTheDocument();
  });

  it('shows each medal tile with its count and every squad holding it', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026');

    const tiles = await screen.findByTestId('championship-tiles');
    expect(tiles).toHaveTextContent('Most 1sts2Birdie Bandits');
    expect(tiles).toHaveTextContent('Most podiums3Birdie Bandits and Casey Crushers');
  });

  it('ranks the squads with points and their finishes 1st to 10th, the viewer marked', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026');

    const row = within(await screen.findByTestId('championship-standing-team-1'));
    // Points shows twice: beside Place on a phone, after the team from sm up.
    expect(row.getAllByText('230')).toHaveLength(2);
    expect(row.getByText('Yours')).toBeInTheDocument();
    expect(screen.getByTestId('championship-progress')).toHaveTextContent('3 contests final');
    fireEvent.click(within(screen.getByRole('region', { name: 'Finishes in 2026' })).getByRole('button', { name: 'How this section works' }));
    expect(await screen.findByText(/Points: Standard\. Contests counted: All contests\./)).toBeInTheDocument();
  });

  it('narrows the standings to the squads whose name matches the search', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026');

    fireEvent.change(await screen.findByTestId('championship-standings-search'), { target: { value: 'fore' } });

    expect(screen.getByTestId('championship-standing-team-3')).toBeInTheDocument();
    expect(screen.queryByTestId('championship-standing-team-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('championship-standing-team-2')).not.toBeInTheDocument();
  });

  it('jumps from a search back to the viewer\'s own row in the standings, highlighted', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026');

    fireEvent.change(await screen.findByTestId('championship-standings-search'), { target: { value: 'fore' } });
    fireEvent.click(screen.getByTestId('championship-standings-jump'));

    expect(await screen.findByTestId('championship-standing-team-1')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('championship-standings-jump')).toHaveTextContent('Jump to Casey Crushers');
    expect(screen.getByTestId('championship-standings-search')).toHaveValue('');
  });

  it('says nobody leads before any contest has counted', async () => {
    primeViewer([], buildRunningChampionship({
      contestsCounted: 0,
      standings: [buildChampionshipStanding()],
      tiles: [{ tile: 'MOST_FIRSTS', count: 0, squads: [] }],
    }));

    renderChampionships('/league/BIGDAWGS/championships/2026');

    expect(await screen.findByTestId('championship-summary')).toHaveTextContent('No contest has counted in 2026 yet.');
    expect(screen.getByTestId('championship-tiles')).toHaveTextContent('Nobody yet');
  });

  it('lists the year\'s final contests newest first with sports league, winner and entries, marking one not counted and one without a result', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026');

    const list = await screen.findByTestId('championship-contests');
    expect(screen.getByTestId('championship-contests-heading')).toHaveTextContent('Contests in 2026');
    expect(within(list).getAllByRole('link').map((link) => link.getAttribute('data-testid'))).toEqual([
      'championship-contest-contest-3',
      'championship-contest-contest-2',
      'championship-contest-contest-1',
    ]);
    expect(screen.getByTestId('championship-contest-contest-1')).toHaveTextContent('Masters Tiers');
    expect(screen.getByTestId('championship-contest-contest-1')).toHaveTextContent('Won by Birdie Bandits · 12 entries');
    expect(screen.getByTestId('championship-contest-contest-1')).toHaveTextContent('PGA Tour');
    expect(screen.getByTestId('championship-contest-contest-2')).toHaveTextContent('Not counted');
    expect(screen.getByTestId('championship-contest-contest-2')).toHaveTextContent('Won by Birdie Bandits · 1 entry');
    expect(screen.getByTestId('championship-contest-contest-3')).toHaveTextContent('No result');
    expect(screen.getByTestId('championship-contest-contest-3')).toHaveTextContent('Every event was cancelled, so nobody placed');
    expect(listYearContestsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' }, query: { year: 2026 } }));
  });

  it('opens a final contest\'s page, which is its leaderboard, from its row', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026');

    fireEvent.click(await screen.findByTestId('championship-contest-contest-1'));

    expect(await screen.findByTestId('leaderboard')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/league/BIGDAWGS/contests/contest-1');
  });

  it('names a closed year\'s contest that no longer exists without a link to it', async () => {
    primeViewer();
    listYearContestsMock.mockResolvedValue(apiSuccess({ contests: [{ ...buildContestResult({ name: 'Gone Tiers' }), id: 'saved-1', contestId: null }] }));

    renderChampionships('/league/BIGDAWGS/championships/2026');

    const row = await screen.findByTestId('championship-contest-saved-1');
    expect(row).toHaveTextContent('Gone Tiers');
    expect(row).not.toHaveAttribute('href');
  });

  it('narrows the contests to a matrix cell\'s when its count is tapped, with the squad\'s place and points, and back to all of them', async () => {
    primeViewer();
    renderChampionships('/league/BIGDAWGS/championships/2026');
    const cell = await screen.findByTestId('championship-standings-finish-2-team-1');
    listSquadCountedContestsMock.mockResolvedValue(apiSuccess({ contests: [
      buildContestResult({ contestId: 'contest-5', name: 'US Open Tiers', squadFinish: { place: 2, tied: true, displayPlace: 'T2', points: 725 } }),
    ] }));

    fireEvent.click(cell);

    expect(await screen.findByTestId('championship-contest-contest-5')).toHaveTextContent('T2 · 72.5 pts');
    expect(screen.getByTestId('championship-contests-heading')).toHaveTextContent('Contests Casey Crushers finished 2nd in 2026');
    expect(screen.getByTestId('championship-standings-finish-2-team-1')).toHaveAttribute('aria-current', 'true');
    expect(listSquadCountedContestsMock).toHaveBeenLastCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-1' }, query: { year: 2026, place: 2 } }));

    fireEvent.click(screen.getByTestId('championship-contests-clear'));

    expect(await screen.findByTestId('championship-contest-contest-3')).toBeInTheDocument();
    expect(screen.getByTestId('championship-contests-heading')).toHaveTextContent('Contests in 2026');
  });

  it('goes back to every contest of the same year, not the current one, and offers the counts\' help only while none is chosen', async () => {
    primeViewer([], buildRunningChampionship({ year: 2025, isOver: true, contestsToGo: 0 }));
    listSquadCountedContestsMock.mockResolvedValue(apiSuccess({ contests: [buildContestResult()] }));
    renderChampionships('/league/BIGDAWGS/championships/2025?squad=team-1&place=2');
    expect(await screen.findByTestId('championship-contests-heading')).toHaveTextContent('Contests Casey Crushers finished 2nd in 2025');
    expect(screen.queryByTestId('championship-contests-heading-help')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('championship-contests-clear'));

    expect(screen.getByTestId('location')).toHaveTextContent(/^\/league\/BIGDAWGS\/championships\/2025$/);
    fireEvent.click(await screen.findByTestId('championship-contests-heading-help'));
    expect(screen.getByTestId('championship-contests-heading-help-callout')).toHaveTextContent('Tap a count in the table to see its contests.');
  });

  it('narrows the contests to every one a squad played when its Played count is tapped', async () => {
    primeViewer();
    renderChampionships('/league/BIGDAWGS/championships/2026');

    fireEvent.click(await screen.findByTestId('championship-standings-played-team-3'));

    await waitFor(() => expect(screen.getByTestId('championship-contests-heading')).toHaveTextContent('Contests Fore Play played in 2026'));
    expect(listSquadCountedContestsMock).toHaveBeenLastCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-3' }, query: { year: 2026 } }));
  });

  it('keeps a cell\'s filter from a shared link, and ignores one naming a squad not in the standings', async () => {
    primeViewer();
    const { unmount } = renderChampionships('/league/BIGDAWGS/championships/2026?squad=team-2&place=1');

    expect(await screen.findByTestId('championship-contests-heading')).toHaveTextContent('Contests Birdie Bandits finished 1st in 2026');
    expect(listSquadCountedContestsMock).toHaveBeenLastCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-2' }, query: { year: 2026, place: 1 } }));
    unmount();

    renderChampionships('/league/BIGDAWGS/championships/2026?squad=team-9&place=1');

    expect(await screen.findByTestId('championship-contests-heading')).toHaveTextContent('Contests in 2026');
    expect(listYearContestsMock).toHaveBeenLastCalledWith(expect.objectContaining({ query: { year: 2026 } }));
  });

  it('says so when the year\'s contests cannot be loaded, keeping the standings', async () => {
    primeViewer();
    listYearContestsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } } });

    renderChampionships('/league/BIGDAWGS/championships/2026');

    expect(await screen.findByTestId('championship-contests-section-error')).toBeInTheDocument();
    expect(screen.getByTestId('championship-standing-team-1')).toBeInTheDocument();
  });

  it('says so when the championship cannot be loaded', async () => {
    primeViewer();
    getChampionshipMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } } });

    renderChampionships('/league/BIGDAWGS/championships/2026');

    expect(await screen.findByTestId('championship-error')).toBeInTheDocument();
  });
});

describe('Championships › Trophy case', () => {
  it('shows a card per cup with its leader, the viewer\'s place and when it is expected to crown, opening its Points race by cup', async () => {
    primeViewer([buildRunningCup(), NFL_CUP]);

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    const pga = await screen.findByTestId('cup-card-cup-pga');
    expect(pga).toHaveTextContent('2026 PGA Tour Season Cup');
    expect(pga).toHaveTextContent('Birdie Bandits leads · you are 2nd');
    expect(pga).toHaveTextContent('Crowned after the Tour Championship');
    expect(pga).toHaveAttribute('href', '/league/BIGDAWGS/championships/2026/race/cups/cup-pga');
    expect(screen.getByTestId('cup-card-cup-nfl')).toHaveTextContent('Casey Crushers leads · you are 1st');
  });

  it('says a cup is crowning now once the API says its season is over but it is not yet crowned', async () => {
    primeViewer([PAST_PGA_CUP]);

    renderChampionships('/league/BIGDAWGS/championships/2025/trophies');

    const card = await screen.findByTestId('cup-card-cup-pga');
    expect(card).toHaveTextContent('2025 PGA Tour Cup');
    expect(card).toHaveTextContent('Crowning now');
    expect(card).not.toHaveTextContent('Crowned after');
  });

  it('says nothing about when a cup crowns while the API does not know when its last event ends', async () => {
    primeViewer([{ ...buildRunningCup(), crownedAt: null, isOver: false, expectedCrowningAt: null, expectedCrowningDay: null, expectedCrowningEvent: null }]);

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    const card = await screen.findByTestId('cup-card-cup-pga');
    expect(card).toHaveTextContent('Birdie Bandits leads · you are 2nd');
    expect(card).not.toHaveTextContent(/crown/i);
  });

  it('leaves off a cup the API does not show yet, explaining when cups show', async () => {
    primeViewer([NHL_CUP]);

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    expect(await screen.findByTestId('trophy-case-empty')).toHaveTextContent('No cups yet.');
    fireEvent.click(screen.getByRole('button', { name: 'How this section works' }));
    expect(screen.getByRole('region', { name: '2026 cups' })).toHaveTextContent('once one of its contests has counted');
    expect(screen.queryByTestId('cup-card-cup-nhl')).not.toBeInTheDocument();
  });

  it('shows a cup as soon as the API says one of its contests has counted', async () => {
    primeViewer([NBA_CUP]);

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    expect(await screen.findByTestId('cup-card-cup-nba')).toHaveTextContent('2026 NBA Cup');
  });

  it('shows each perpetual trophy under the cups by the API\'s name, with a plate per Season by its name, naming every winner, and a Season with no result', async () => {
    primeViewer([buildRunningCup()]);
    const casey = { squadId: 'team-1', squadName: 'Casey Crushers', squadIconKey: 'CAPTAIN_SMILE_FIELD' } as const;
    const birdies = { squadId: 'team-2', squadName: 'Birdie Bandits', squadIconKey: 'CAPTAIN_SMILE_FIELD' } as const;
    listPerpetualTrophiesMock.mockResolvedValue(apiSuccess({ trophies: [{
      templateId: '11111111-1111-4111-8111-111111111111',
      slotDefinitionIds: ['33333333-3333-4333-8333-333333333333'],
      name: 'Super Bowl Squares',
      sportLeagueName: 'NFL',
      contestType: 'SQUARES',
      plates: [
        { seasonId: 'season-2026', seasonName: '2026-27', year: 2026, winners: [casey, birdies] },
        { seasonId: 'season-2025', seasonName: '2025-26', year: 2025, winners: [] },
        { seasonId: 'season-2024', seasonName: '2024-25', year: 2024, winners: [birdies] },
      ],
    }] }));

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    const trophy = await screen.findByTestId('perpetual-trophy-11111111-1111-4111-8111-111111111111-33333333-3333-4333-8333-333333333333');
    expect(trophy).toHaveTextContent('Super Bowl Squares');
    expect(within(trophy).getByTestId('perpetual-plate-season-2026')).toHaveTextContent('2026-27Casey Crushers and Birdie Bandits');
    expect(within(trophy).getByTestId('perpetual-plate-season-2025')).toHaveTextContent('2025-26No result');
    expect(within(trophy).getByTestId('perpetual-plate-season-2024')).toHaveTextContent('2024-25Birdie Bandits');
    expect(screen.getByTestId('cup-card-cup-pga')).toBeInTheDocument();
  });

  it('tells apart the men\'s and women\'s trophies of a shared series by their sports league', async () => {
    primeViewer([buildRunningCup()]);
    const draw = (templateId: string, sportLeagueName: string) => ({
      templateId,
      slotDefinitionIds: [],
      name: 'US Open Bracket',
      sportLeagueName,
      contestType: 'BRACKET',
      plates: [
        { seasonId: `${sportLeagueName}-2026`, seasonName: '2026', year: 2026, winners: [] },
        { seasonId: `${sportLeagueName}-2025`, seasonName: '2025', year: 2025, winners: [] },
      ],
    } as const);
    listPerpetualTrophiesMock.mockResolvedValue(apiSuccess({ trophies: [
      draw('11111111-1111-4111-8111-111111111111', 'ATP'),
      draw('22222222-2222-4222-8222-222222222222', 'WTA'),
    ] }));

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    expect(await screen.findByTestId('perpetual-trophy-11111111-1111-4111-8111-111111111111')).toHaveTextContent('US Open BracketATP');
    expect(screen.getByTestId('perpetual-trophy-22222222-2222-4222-8222-222222222222')).toHaveTextContent('US Open BracketWTA');
  });

  it('shows the perpetual trophies even in a year with no cup on show', async () => {
    primeViewer([NHL_CUP]);
    listPerpetualTrophiesMock.mockResolvedValue(apiSuccess({ trophies: [{
      templateId: '11111111-1111-4111-8111-111111111111',
      slotDefinitionIds: ['33333333-3333-4333-8333-333333333333'],
      name: 'Masters Tiered',
      sportLeagueName: 'PGA Tour',
      contestType: 'TIERED',
      plates: [
        { seasonId: 'season-2025', seasonName: '2025', year: 2025, winners: [] },
        { seasonId: 'season-2024', seasonName: '2024', year: 2024, winners: [] },
      ],
    }] }));

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    expect(await screen.findByTestId('perpetual-trophies')).toHaveTextContent('Masters Tiered');
    expect(screen.getByTestId('trophy-case-empty')).toBeInTheDocument();
  });

  it('lists the cups the API shows and leaves out one it does not, beside them', async () => {
    primeViewer([NHL_CUP, NFL_CUP]);

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    expect(await screen.findByTestId('cup-card-cup-nfl')).toBeInTheDocument();
    expect(screen.queryByTestId('cup-card-cup-nhl')).not.toBeInTheDocument();
  });

  it('shows cups without perpetual trophies on a plan with cup standings and no trophy shelf', async () => {
    primeViewer([NFL_CUP], undefined, 'MEMBER', Object.values(PlanFeature).filter((feature) => feature !== PlanFeature.TROPHY_SHELF));

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    expect(await screen.findByTestId('cup-card-cup-nfl')).toBeInTheDocument();
    expect(screen.queryByTestId('perpetual-trophies')).not.toBeInTheDocument();
    expect(listPerpetualTrophiesMock).not.toHaveBeenCalled();
  });

  it('says so when the cups cannot be loaded', async () => {
    primeViewer();
    listCupsMock.mockRejectedValue(new Error('down'));

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    expect(await screen.findByTestId('trophy-case-error')).toHaveTextContent("We couldn't load this year's cups.");
  });

  it('announces a cup the API says was crowned recently, naming its winner, to every member', async () => {
    primeViewer([buildCup({ ...CROWNED_NFL_CUP, isRecentlyCrowned: true })]);

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    const crowned = await screen.findByTestId('crowned-cup-cup-nfl');
    expect(within(crowned).getByRole('heading', { name: '2026 NFL Cup' })).toBeInTheDocument();
    expect(within(crowned).getByTestId('crowned-cup-winners-cup-nfl-winner')).toHaveTextContent('ChampionCasey Crushers200 points');
    expect(within(crowned).getByTestId('crowned-cup-winners-cup-nfl-silver')).toHaveTextContent('Birdie Bandits160 points');
    expect(within(crowned).getByTestId('crowned-cup-winners-cup-nfl-yours')).toHaveTextContent('You finished 1st of 2');
  });

  it('heads each of two recently crowned cups with its own name, so their winners are told apart', async () => {
    primeViewer([
      buildCup({ ...CROWNED_NFL_CUP, isRecentlyCrowned: true }),
      buildCup({ ...CROWNED_NFL_CUP, id: 'cup-nfl-clutch', name: '2026 NFL Clutch Card Cup', isRecentlyCrowned: true }),
    ]);

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    expect(within(await screen.findByTestId('crowned-cup-cup-nfl')).getByRole('heading', { name: '2026 NFL Cup' })).toBeInTheDocument();
    expect(within(screen.getByTestId('crowned-cup-cup-nfl-clutch')).getByRole('heading', { name: '2026 NFL Clutch Card Cup' })).toBeInTheDocument();
  });

  it('gives a viewer whose team is not in a crowned cup its winners and no finish of their own', async () => {
    primeViewer([buildCup({
      ...CROWNED_NFL_CUP,
      isRecentlyCrowned: true,
      standings: [buildCupStanding({ squadId: 'team-2', squadName: 'Birdie Bandits', points: 1600, podiumPlace: 'FIRST' })],
    })]);

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    expect(await screen.findByTestId('crowned-cup-winners-cup-nfl-winner')).toHaveTextContent('Birdie Bandits');
    expect(screen.queryByTestId('crowned-cup-winners-cup-nfl-yours')).not.toBeInTheDocument();
  });

  it('announces nothing for a recently crowned cup nobody won on points', async () => {
    const scoreless = buildCup({
      ...CROWNED_NFL_CUP,
      isRecentlyCrowned: true,
      standings: [buildCupStanding({ points: 0, wins: 0, podiums: 0, contestsCounted: 0, pointsAfter: [0], trophy: null })],
    });
    primeViewer([scoreless]);

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    expect(await screen.findByTestId('cup-card-cup-nfl')).toHaveTextContent('Crowned');
    expect(screen.queryByTestId('crowned-cup-cup-nfl')).not.toBeInTheDocument();
  });

  it('stops announcing a crowned cup once the API no longer calls it recent, and offers nobody a crown button', async () => {
    primeViewer([CROWNED_NFL_CUP], undefined, 'COMMISSIONER');

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    expect(await screen.findByTestId('cup-card-cup-nfl')).toHaveTextContent('Crowned');
    expect(screen.queryByTestId('crowned-cup-cup-nfl')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /crown/i })).not.toBeInTheDocument();
  });
});

describe('Championships › Points race', () => {
  it('opens the year\'s first cup on show when the tab is chosen, offering each cup on show in the cup picker', async () => {
    primeViewer([NHL_CUP, buildRunningCup(), NFL_CUP]);

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');
    fireEvent.click(await screen.findByTestId('championships-tab-race'));

    expect(await screen.findByTestId('points-race')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/league/BIGDAWGS/championships/2026/race/cups/cup-pga'));
    const picker = await screen.findByTestId('cup-picker');
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['PGA Tour Season Cup', 'NFL Season Cup']);
    expect(picker).toHaveDisplayValue('PGA Tour Season Cup');
  });

  it('still opens a cup not yet on show from a link straight to it, offering it in the picker too', async () => {
    primeViewer([NHL_CUP, buildRunningCup()]);

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-nhl');

    expect(await screen.findByRole('heading', { name: '2026 NHL Cup' })).toBeInTheDocument();
    expect(screen.getByTestId('cup-picker')).toHaveDisplayValue('NHL Season Cup');
  });

  it('sends an old link naming a sports league to that league\'s Season Cup by its id, and a squad\'s old link to its points in it', async () => {
    const nflDivisionCup = buildCup({ ...NFL_CUP, id: 'cup-nfl-division', nameKind: 'CLUTCH', isSportLeagueDefault: false, name: '2026 NFL Clutch Card Cup' });
    primeViewer([nflDivisionCup, NFL_CUP]);

    const { unmount } = renderChampionships('/league/BIGDAWGS/championships/2026/race/sport-league-nfl');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/league\/BIGDAWGS\/championships\/2026\/race\/cups\/cup-nfl$/));
    unmount();

    renderChampionships('/league/BIGDAWGS/championships/2026/race/sport-league-nfl/squads/team-1');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/league/BIGDAWGS/championships/2026/race/cups/cup-nfl/squads/team-1'));
  });

  it('sends an old link naming a sports league with no cup that year to the Points race', async () => {
    primeViewer([NFL_CUP]);

    renderChampionships('/league/BIGDAWGS/championships/2026/race/sport-league-nba');

    await waitFor(() => expect(screen.getByTestId('location')).not.toHaveTextContent('sport-league-nba'));
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/league\/BIGDAWGS\/championships\/2026\/race/);
  });

  it('shows the leader, the viewer\'s place and gap, and the live contest as the next to count', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga');

    const race = await screen.findByTestId('points-race');
    await screen.findByTestId('cup-standings');
    expect(race).toHaveTextContent('LeaderBirdie Bandits180 pts');
    expect(race).toHaveTextContent('You2nd15 behind');
    expect(race).toHaveTextContent('Next to countTour Championship TiersLive now');
  });

  it('tells a viewer in 1st of a running cup that they are in the lead, not that they are 0 behind', async () => {
    primeViewer([buildCup({
      ...buildRunningCup(),
      standings: [buildCupStanding({ points: 180, podiumPlace: 'FIRST' })],
    })]);

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga');

    await screen.findByTestId('cup-standings');
    const race = screen.getByTestId('points-race');
    expect(race).toHaveTextContent('You1stIn the lead');
    expect(race).not.toHaveTextContent('behind');
  });

  it('keeps focus on the cup picker after a cup is chosen', async () => {
    primeViewer([buildRunningCup(), NFL_CUP]);

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga');

    const picker = await screen.findByTestId('cup-picker');
    picker.focus();
    fireEvent.change(picker, { target: { value: '/league/BIGDAWGS/championships/2026/race/cups/cup-nfl' } });

    expect(await screen.findByRole('heading', { name: '2026 NFL Cup' })).toBeInTheDocument();
    expect(screen.getByTestId('cup-picker')).toHaveFocus();
  });

  it('ranks the squads with movement, points, wins and contests, each opening its cup points, the viewer marked', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga');

    const leader = await screen.findByTestId('cup-standing-team-2');
    expect(within(leader).getByRole('cell', { name: 'Up 1 place' })).toHaveTextContent('▲1');
    expect(leader).toHaveTextContent('180');
    const mine = screen.getByTestId('cup-standing-team-1');
    expect(within(mine).getByText('Down 1 place')).toBeInTheDocument();
    expect(within(mine).getByText('Yours')).toBeInTheDocument();
    expect(within(mine).getByRole('link', { name: 'Casey Crushers' })).toHaveAttribute(
      'href',
      '/league/BIGDAWGS/championships/2026/race/cups/cup-pga/squads/team-1',
    );
  });

  it('jumps to the viewer\'s own row in the cup standings, highlighted', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga');

    fireEvent.click(await screen.findByTestId('cup-standings-jump'));

    expect(await screen.findByTestId('cup-standing-team-1')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('cup-standing-team-2')).not.toHaveAttribute('aria-current');
  });

  it('asks for the projection only when the viewer chooses it, once each time and never on a timer, then shows where each team would stand', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga');

    const ifEnded = await screen.findByTestId('cup-projection-show');
    // The page as it stands: the saved standings, no projected column and no request for one.
    expect(screen.getByTestId('cup-standing-team-2')).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /If it ended now/ })).not.toBeInTheDocument();
    expect(getCupProjectionMock).not.toHaveBeenCalled();

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(ifEnded);

      expect(await screen.findByTestId('cup-standings-projected-team-1')).toHaveTextContent('1st · 265');
      expect(screen.getByTestId('cup-standings-projected-team-2')).toHaveTextContent('2nd · 260');
      expect(screen.getByRole('columnheader', { name: /If it ended now/ })).toBeInTheDocument();
      expect(screen.getByTestId('cup-projection-as-of')).toHaveTextContent(/^Worked out Aug 29, 2026/);
      await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
      expect(getCupProjectionMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
    expect(getCupProjectionMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', cupId: 'cup-pga' } }));

    fireEvent.click(screen.getByTestId('cup-standings-now'));
    await waitFor(() => expect(screen.queryByRole('columnheader', { name: /If it ended now/ })).not.toBeInTheDocument());
    fireEvent.click(screen.getByTestId('cup-projection-show'));
    await waitFor(() => expect(getCupProjectionMock).toHaveBeenCalledTimes(2));
  });

  it('names the live contest in the title\'s (?) help once the projected column shows', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga');

    fireEvent.click(await screen.findByTestId('cup-projection-show'));
    await screen.findByTestId('cup-standings-projected-team-1');
    expect(screen.queryByText(/The greyed column shows/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('points-race-cup-title-help'));
    expect(screen.getByTestId('points-race-cup-title-help-callout')).toHaveTextContent(
      'The greyed column shows where each team would stand if Tour Championship Tiers ended now.',
    );
  });

  it('drops the projection when the viewer opens another cup, and shows none on coming back', async () => {
    primeViewer([buildRunningCup(), NFL_CUP]);

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga');

    fireEvent.click(await screen.findByTestId('cup-projection-show'));
    await screen.findByTestId('cup-standings-projected-team-1');
    fireEvent.change(screen.getByTestId('cup-picker'), { target: { value: '/league/BIGDAWGS/championships/2026/race/cups/cup-nfl' } });
    await waitFor(() => expect(screen.queryByTestId('cup-projection-show')).not.toBeInTheDocument());
    fireEvent.change(screen.getByTestId('cup-picker'), { target: { value: '/league/BIGDAWGS/championships/2026/race/cups/cup-pga' } });

    expect(await screen.findByTestId('cup-projection-show')).toBeInTheDocument();
    expect(screen.queryByTestId('cup-standings-projected-team-1')).not.toBeInTheDocument();
    expect(getCupProjectionMock).toHaveBeenCalledTimes(1);
  });

  it('offers no projection for a cup the API says has none, and asks for none', async () => {
    primeViewer([NFL_CUP, CROWNED_NFL_CUP]);

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-nfl');

    expect(await screen.findByTestId('points-race')).toBeInTheDocument();
    expect(screen.queryByTestId('cup-projection-show')).not.toBeInTheDocument();
    expect(getCupProjectionMock).not.toHaveBeenCalled();
  });

  it('reads the cup again when its live contest ended before the press, so the switch goes', async () => {
    primeViewer();
    getCupProjectionMock.mockResolvedValue(apiSuccess({ projection: { ...buildRunningCupProjection(), contests: [] } }));

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga');

    const ifEnded = await screen.findByTestId('cup-projection-show');
    listCupsMock.mockResolvedValue(apiSuccess({ cups: [{ ...buildRunningCup(), isProjectionOffered: false }] }));
    fireEvent.click(ifEnded);

    await waitFor(() => expect(screen.queryByTestId('cup-projection-show')).not.toBeInTheDocument());
    expect(screen.queryByRole('columnheader', { name: /If it ended now/ })).not.toBeInTheDocument();
  });

  it('reads the cup again when it was crowned before the press, so its final standings replace the switch and no error shows', async () => {
    primeViewer();
    getCupProjectionMock.mockResolvedValue({ error: { error: { code: 'CUP_CROWNED', kind: 'CONFLICT', message: 'The cup is crowned' } } });

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga');

    const ifEnded = await screen.findByTestId('cup-projection-show');
    listCupsMock.mockResolvedValue(apiSuccess({ cups: [{ ...buildRunningCup(), isProjectionOffered: false, status: 'CROWNED' }] }));
    fireEvent.click(ifEnded);

    await waitFor(() => expect(screen.queryByTestId('cup-projection-show')).not.toBeInTheDocument());
    expect(screen.queryByTestId('cup-projection-error')).not.toBeInTheDocument();
    expect(getCupProjectionMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the standings and says so when the projection cannot be worked out', async () => {
    primeViewer();
    getCupProjectionMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } } });

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga');

    fireEvent.click(await screen.findByTestId('cup-projection-show'));
    expect(await screen.findByTestId('cup-projection-error')).toBeInTheDocument();
    expect(screen.getByTestId('cup-standing-team-2')).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /If it ended now/ })).not.toBeInTheDocument();
  });

  it('draws the race of the top squads, the viewer\'s line heavier', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga');

    const chart = await screen.findByTestId('cup-race-chart');
    expect(within(chart).getByRole('img')).toHaveAccessibleName(
      'Points after each counted contest. Birdie Bandits 180, Casey Crushers 165, Bogey Men 135.',
    );
    expect(screen.getByTestId('cup-race-line-team-1')).toHaveAttribute('stroke-width', '3.5');
    expect(screen.getByTestId('cup-race-line-team-2')).toHaveAttribute('stroke-width', '2');
  });

  it('gives the viewer\'s place no gap to the leader while nothing has counted, rather than "0 behind"', async () => {
    primeViewer([NHL_CUP]);

    renderChampionships('/league/BIGDAWGS/championships/2026/race/sport-league-nhl');

    await screen.findByTestId('cup-standings');
    const race = screen.getByTestId('points-race');
    expect(race).toHaveTextContent('LeaderNobody yet');
    expect(race).toHaveTextContent('You1stNext to count');
    expect(race).not.toHaveTextContent('behind');
  });

  it('waits to draw the race until a contest has counted', async () => {
    primeViewer([NHL_CUP]);

    renderChampionships('/league/BIGDAWGS/championships/2026/race/sport-league-nhl');

    expect(await screen.findByText('The chart starts once a contest has counted.')).toBeInTheDocument();
    expect(screen.queryByTestId('cup-race-chart')).not.toBeInTheDocument();
  });

  it('lists every contest with its state and no weight mark, each opening its contest page', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga');

    const final = await screen.findByTestId('cup-contest-contest-2');
    expect(final).toHaveTextContent('Won by Birdie Bandits');
    expect(final).not.toHaveTextContent('x1.5');
    expect(final).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-2');
    expect(screen.getByTestId('cup-contest-contest-4')).toHaveTextContent('Live');
    expect(screen.getByTestId('cup-contest-contest-4')).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-4');
  });

  it('opens an open contest in the cup on its contest page, since it has no leaderboard before picks are revealed', async () => {
    const running = buildRunningCup();
    primeViewer([{
      ...running,
      contests: [
        ...running.contests,
        buildCupContest({
          contestId: 'contest-6', name: 'Open Championship Tiers', count: 'OPEN',
          firstEventStartsAt: '2099-07-16T12:00:00.000Z', completedAt: null,
        }),
      ],
    }]);

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga');

    expect(await screen.findByTestId('cup-contest-contest-6')).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-6');
    expect(screen.getByTestId('cup-contest-contest-6-date')).toHaveTextContent('Starts');
    expect(screen.getByTestId('cup-contest-contest-6-status')).toHaveTextContent(/^Open$/);
    expect(screen.getByTestId('cup-contest-contest-4-status')).toHaveTextContent(/^Live$/);
    expect(screen.getByTestId('cup-contest-contest-1-status')).toHaveTextContent(/^Final$/);
  });

  it('puts a crowned cup\'s winners above its standings, with its champion and crowning date, and no next contest', async () => {
    primeViewer([CROWNED_NFL_CUP]);

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-nfl');

    expect(await screen.findByTestId('cup-winners-winner')).toHaveTextContent('Casey Crushers');
    expect(screen.getByTestId('cup-winners-silver')).toHaveTextContent('Birdie Bandits');
    expect(screen.getByTestId('points-race-summary')).toHaveTextContent(/^NFL · Crowned /);
    expect(screen.getByTestId('cup-winners-winner')).toHaveTextContent('Champion');
    expect(screen.queryByText('Next to count')).not.toBeInTheDocument();
    expect(screen.getByTestId('points-race')).toHaveTextContent('ChampionCasey Crushers');
    expect(screen.getByTestId('cup-winners')).toHaveTextContent('You finished 1st of 2');
    expect(screen.getByTestId('points-race')).toHaveTextContent('You1st');
    expect(screen.getByTestId('points-race')).not.toHaveTextContent('In the lead');
  });

  it('names two teams tied for 1st in a crowned cup as its champions, counting every team in the viewer\'s finish', async () => {
    const tied = { points: 2000, position: 1, tied: true, displayPosition: 'T1', podiumPlace: 'FIRST' } as const;
    primeViewer([buildCup({
      ...CROWNED_NFL_CUP,
      standings: [
        buildCupStanding({ ...tied, squadId: 'team-1', squadName: 'Casey Crushers' }),
        buildCupStanding({ ...tied, squadId: 'team-2', squadName: 'Birdie Bandits' }),
        buildCupStanding({ squadId: 'team-3', squadName: 'Fore Play', position: 3, displayPosition: '3', points: 900, podiumPlace: 'THIRD' }),
      ],
    })]);

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-nfl');

    expect(await screen.findByTestId('cup-winners')).toHaveTextContent('You finished 1st of 3');
    expect(screen.getByTestId('points-race')).toHaveTextContent('ChampionsCasey Crushers and Birdie Bandits');
  });

  it('keeps a crowned cup\'s contest that has since been deleted by its saved name and winner, opening nothing', async () => {
    primeViewer([CROWNED_NFL_CUP]);

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-nfl');

    const deleted = await screen.findByTestId('cup-contest-saved-pro-bowl');
    expect(deleted).toHaveTextContent('Pro Bowl Picks');
    expect(deleted).toHaveTextContent('Won by Casey Crushers');
    expect(deleted).not.toHaveAttribute('href');
    expect(screen.getByTestId('cup-contest-nfl-1')).toHaveAttribute('href', '/league/BIGDAWGS/contests/nfl-1');
  });

  it('says a cup whose season is over is crowning now, with its finishing leader, no movement, no next contest and no winners banner yet', async () => {
    primeViewer([PAST_PGA_CUP]);

    renderChampionships('/league/BIGDAWGS/championships/2025/race/cups/cup-pga');

    expect(await screen.findByTestId('points-race-summary')).toHaveTextContent('PGA Tour · Crowning now');
    expect(screen.getByTestId('points-race')).toHaveTextContent('Finished 1stBirdie Bandits');
    expect(screen.queryByText('Next to count')).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Move' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('cup-winners')).not.toBeInTheDocument();
  });

  it('keeps a past season\'s cup live while a contest of its season is still live, as NFL playoffs in the new year', async () => {
    primeViewer([PAST_NFL_CUP_STILL_LIVE]);

    renderChampionships('/league/BIGDAWGS/championships/2025/race/cups/cup-nfl');

    await screen.findByTestId('cup-standings');
    expect(screen.getByTestId('points-race')).toHaveTextContent('Next to countPlayoff PicksLive now');
    expect(screen.getByRole('columnheader', { name: 'Move' })).toBeInTheDocument();
  });

  it('says the league has no such cup for a cup id it has none of in that year', async () => {
    primeViewer();

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-mlb');

    expect(await screen.findByTestId('points-race-no-cup')).toHaveTextContent('Cup not found');
    expect(screen.getByTestId('points-race-trophy-case')).toHaveAttribute('href', '/league/BIGDAWGS/championships/2026/trophies');
  });
});

describe('Championships › a squad\'s cup points', () => {
  it('shows the squad\'s total and each counted contest with its place and points, opening its contest page, from one read of the cup by its id', async () => {
    primeViewer();
    getCupSquadPointsMock.mockResolvedValue(apiSuccess({
      squadPoints: {
        cupId: 'cup-pga',
        cupName: '2026 PGA Tour Cup',
        squadId: 'team-1',
        squadName: 'Casey Crushers',
        points: 1650,
        contests: [
          { id: 'contest-1', contestId: 'contest-1', name: 'Masters Tiers', completedAt: '2026-04-13T22:00:00.000Z', place: 1, displayPlace: '1', rankedEntryCount: 12, points: 1000 },
          { id: 'contest-2', contestId: 'contest-2', name: 'PGA Championship Budget', completedAt: '2026-05-17T22:00:00.000Z', place: 4, displayPlace: 'T4', rankedEntryCount: 12, points: 650 },
          { id: 'saved-5', contestId: null, name: 'Skipped Open', completedAt: '2026-06-01T22:00:00.000Z', place: null, displayPlace: null, rankedEntryCount: 9, points: 0 },
        ],
      },
    }));

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga/squads/team-1');

    expect(await screen.findByTestId('cup-squad-points-total')).toHaveTextContent('165 pts');
    expect(getCupSquadPointsMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1', cupId: 'cup-pga', squadId: 'team-1' },
    }));
    expect(listCupsMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('cup-squad-contest-contest-2')).toHaveTextContent('T4 of 12');
    expect(screen.getByTestId('cup-squad-contest-contest-2')).not.toHaveTextContent('x1.5');
    expect(within(screen.getByTestId('cup-squad-contest-contest-2')).getByRole('link')).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-2');
    expect(screen.getByTestId('cup-squad-contest-saved-5')).toHaveTextContent('No entry');
    // The contest is gone, so its row opens nothing.
    expect(within(screen.getByTestId('cup-squad-contest-saved-5')).queryByRole('link')).not.toBeInTheDocument();
    // The day it finished stands under its name, and the squad's points in their own column.
    expect(screen.getByTestId('cup-squad-contests-contest-contest-2-detail')).toHaveTextContent('May 17, 2026');
    expect(screen.getByTestId('cup-squad-contests-points-contest-2')).toHaveTextContent('65');
    expect(screen.getByTestId('cup-squad-points-cup')).toHaveTextContent('2026 PGA Tour Cup');
    expect(screen.getByTestId('navigation-way-back')).toHaveAttribute(
      'href',
      '/league/BIGDAWGS/championships/2026/race/cups/cup-pga',
    );
  });

  it('says the league has no such cup or team when the read finds no cup by that id, as it answers the same for a team', async () => {
    primeViewer();
    getCupSquadPointsMock.mockResolvedValue({
      error: { error: { code: 'CUP_NOT_FOUND', kind: 'NOT_FOUND', message: 'The league has no 2026 cup for that sports league.' } },
    });

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-mlb/squads/team-1');

    expect(await screen.findByTestId('cup-squad-points-section-error')).toHaveTextContent('This league has no such cup or team in 2026.');
    expect(screen.getByTestId('cup-squad-points-section-error')).not.toHaveTextContent('couldn');
    expect(screen.queryByTestId('state-retry')).not.toBeInTheDocument();
  });

  it('says the points could not load when the read fails for another reason', async () => {
    primeViewer();
    getCupSquadPointsMock.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Something broke.' } },
    });

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga/squads/team-1');

    expect(await screen.findByTestId('cup-squad-points-section-error')).toBeInTheDocument();
  });
});

const BANDITS = { squadId: 'team-2', squadName: 'Birdie Bandits', squadIconKey: 'CAPTAIN_SMILE_SUNSET' as const };
const CRUSHERS = { squadId: 'team-1', squadName: 'Casey Crushers', squadIconKey: 'CAPTAIN_SMILE_FIELD' as const };

/** 2026 so far led by the Bandits, and 2025 won by both, with a crowned NFL cup and a PGA cup too small to show. */
const SUMMARY = {
  tiles: [
    { tile: 'MOST_CHAMPIONSHIPS' as const, count: 1, squads: [BANDITS, CRUSHERS] },
    { tile: 'MOST_CUPS' as const, count: 0, squads: [] },
  ],
  years: [
    {
      year: 2026,
      isOver: false,
      champions: [BANDITS],
      cups: [{ cupId: 'cup-nfl-2026', sportLeagueId: 'sport-league-nfl', name: '2026 NFL Cup', status: 'OPEN' as const, contestsCounted: 2, winners: [CRUSHERS] }],
    },
    {
      year: 2025,
      isOver: true,
      champions: [BANDITS, CRUSHERS],
      cups: [
        { cupId: 'cup-nfl-2025', sportLeagueId: 'sport-league-nfl', name: '2025 NFL Cup', status: 'CROWNED' as const, contestsCounted: 17, winners: [BANDITS] },
      ],
    },
  ],
};

describe('Championships › All years', () => {
  it('opens from the All years tab under the same header, with that tab selected and no season picker', async () => {
    primeViewer();
    getHistorySummaryMock.mockResolvedValue(apiSuccess({ summary: SUMMARY }));
    renderChampionships('/league/BIGDAWGS/championships/2026');

    fireEvent.click(await screen.findByTestId('championships-tab-all-years'));

    expect(await screen.findByTestId('all-years-page')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/league/BIGDAWGS/history');
    expect(screen.getByRole('heading', { level: 1, name: 'All years' })).toBeInTheDocument();
    expect(screen.getByTestId('championships-tab-all-years')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('championships-tab-championship')).not.toHaveAttribute('aria-current');
    expect(screen.queryByTestId('championships-year')).not.toBeInTheDocument();
  });

  it('opens the league\'s current championship year from the API on its Championship, Trophy case and Points race tabs', async () => {
    primeViewer();
    getHistorySummaryMock.mockResolvedValue(apiSuccess({ summary: SUMMARY }));
    renderChampionships('/league/BIGDAWGS/history');

    // The views open the league's current year once it answers; Championships opens it before then.
    await waitFor(() => expect(screen.getByTestId('championships-tab-championship')).toHaveAttribute('href', '/league/BIGDAWGS/championships/2026'));
    expect(screen.getByTestId('championships-tab-trophies')).toHaveAttribute('href', '/league/BIGDAWGS/championships/2026/trophies');
    expect(screen.getByTestId('championships-tab-race')).toHaveAttribute('href', '/league/BIGDAWGS/championships/2026/race');

    fireEvent.click(screen.getByTestId('championships-tab-trophies'));

    expect(await screen.findByRole('heading', { level: 1, name: '2026 Championship Race' })).toBeInTheDocument();
    expect(screen.getByTestId('championships-tab-trophies')).toHaveAttribute('aria-current', 'page');
  });

  it('says the record book could not load when its read fails, beside the history that did', async () => {
    primeViewer();
    getHistorySummaryMock.mockResolvedValue(apiSuccess({ summary: SUMMARY }));
    listRecordsMock.mockRejectedValue(new Error('down'));

    renderChampionships('/league/BIGDAWGS/history');

    expect(await screen.findByTestId('record-book-error')).toHaveTextContent("We couldn't load the record book.");
    expect(screen.getByTestId('all-years-list')).toBeInTheDocument();
  });

  it('says the league\'s history could not load when its read fails', async () => {
    primeViewer();
    getHistorySummaryMock.mockRejectedValue(new Error('down'));

    renderChampionships('/league/BIGDAWGS/history');

    expect(await screen.findByTestId('all-years-error')).toHaveTextContent("We couldn't load the league's history.");
  });

  it('leads back to Welcome from the All years of a league that is not there', async () => {
    primeViewer();
    getLeagueByCodeMock.mockResolvedValue({
      error: { error: { code: 'LEAGUE_NOT_FOUND', kind: 'NOT_FOUND', message: 'Not found' } },
      response: { status: 404 },
    });

    renderChampionships('/league/NOSUCH/history');

    expect(await screen.findByTestId('all-years-page-not-found-back')).toHaveAttribute('href', '/welcome');
  });

  it('shows the most championships and cups won, naming every squad tied, and nobody on a tile nobody has', async () => {
    primeViewer();
    getHistorySummaryMock.mockResolvedValue(apiSuccess({ summary: SUMMARY }));

    renderChampionships('/league/BIGDAWGS/history');

    const tiles = await screen.findByTestId('all-years-tiles');
    expect(tiles).toHaveTextContent('Most championships1Birdie Bandits and Casey Crushers');
    expect(tiles).toHaveTextContent('Most cups0Nobody yet');
  });

  it('lists each year newest first, the current one so far with its leader, and each cup the API sends with its champion or leader', async () => {
    primeViewer();
    getHistorySummaryMock.mockResolvedValue(apiSuccess({ summary: SUMMARY }));

    renderChampionships('/league/BIGDAWGS/history');

    expect(await screen.findByTestId('all-years-year-2026')).toHaveTextContent('2026 so far');
    expect(screen.getByTestId('all-years-year-2026')).toHaveTextContent('Birdie Bandits leads');
    expect(screen.getByTestId('all-years-cup-cup-nfl-2026')).toHaveTextContent('2026 NFL CupCasey Crushers leads');
    expect(screen.getByTestId('all-years-year-2025')).toHaveTextContent('Champions: Birdie Bandits and Casey Crushers');
    expect(screen.getByTestId('all-years-cup-cup-nfl-2025')).toHaveTextContent('2025 NFL CupWon by Birdie Bandits');
    expect(within(screen.getByTestId('all-years-list')).getAllByRole('heading').map((heading) => heading.textContent)).toEqual(['2026 so far', '2025']);
  });

  it('opens a year\'s Championship tab from its row, and a cup\'s Points race from its line', async () => {
    primeViewer();
    getHistorySummaryMock.mockResolvedValue(apiSuccess({ summary: SUMMARY }));
    renderChampionships('/league/BIGDAWGS/history');

    expect(await screen.findByTestId('all-years-year-link-2025')).toHaveAttribute('href', '/league/BIGDAWGS/championships/2025');
    expect(screen.getByTestId('all-years-cup-cup-nfl-2025')).toHaveAttribute('href', '/league/BIGDAWGS/championships/2025/race/cups/cup-nfl-2025');
  });

  it('shows the record book: each record\'s holders under its name, every one on a tie, with the year or contest it was set in, then the next best', async () => {
    primeViewer();
    getHistorySummaryMock.mockResolvedValue(apiSuccess({ summary: SUMMARY }));
    const casey = { squadId: 'team-1', squadName: 'Casey Crushers', squadIconKey: 'CAPTAIN_SMILE_FIELD' } as const;
    const birdies = { squadId: 'team-2', squadName: 'Birdie Bandits', squadIconKey: 'CAPTAIN_SMILE_FIELD' } as const;
    listRecordsMock.mockResolvedValue(apiSuccess({ records: [
      {
        type: 'MOST_WINS_IN_A_YEAR', isHallOfLame: false,
        best: { value: 4, holders: [{ squad: birdies, year: 2025, contestId: null, contestName: null }, { squad: casey, year: 2024, contestId: null, contestName: null }] },
        nextBest: { value: 1, holders: [{ squad: casey, year: 2025, contestId: null, contestName: null }] },
      },
      {
        type: 'BIGGEST_FIELD_WON', isHallOfLame: false,
        best: { value: 48, holders: [{ squad: casey, year: 2025, contestId: 'contest-1', contestName: 'Masters Pick 6' }] },
        nextBest: null,
      },
    ] }));

    renderChampionships('/league/BIGDAWGS/history');

    expect(await screen.findByTestId('record-MOST_WINS_IN_A_YEAR')).toHaveTextContent('Most wins in a year4 wins · Birdie Bandits (2025) and Casey Crushers (2024)Next best: 1 win · Casey Crushers (2025)');
    expect(screen.getByTestId('record-BIGGEST_FIELD_WON')).toHaveTextContent('Biggest field won48 entries · Casey Crushers, Masters Pick 6 (2025)');
    expect(screen.getByTestId('record-BIGGEST_FIELD_WON')).not.toHaveTextContent('Next best');
  });

  it('shows the Hall of Lame below the record book, each with its own records', async () => {
    primeViewer();
    getHistorySummaryMock.mockResolvedValue(apiSuccess({ summary: SUMMARY }));
    const casey = { squadId: 'team-1', squadName: 'Casey Crushers', squadIconKey: 'CAPTAIN_SMILE_FIELD' } as const;
    listRecordsMock.mockResolvedValue(apiSuccess({ records: [
      { type: 'MOST_WINS_ALL_TIME', isHallOfLame: false, best: { value: 3, holders: [{ squad: casey, year: null, contestId: null, contestName: null }] }, nextBest: null },
      { type: 'MOST_RUNNER_UPS', isHallOfLame: true, best: { value: 5, holders: [{ squad: casey, year: null, contestId: null, contestName: null }] }, nextBest: null },
      { type: 'LONGEST_DROUGHT', isHallOfLame: true, best: { value: 7, holders: [{ squad: casey, year: 2026, contestId: null, contestName: null }] }, nextBest: null },
    ] }));

    renderChampionships('/league/BIGDAWGS/history');

    const lame = await screen.findByTestId('hall-of-lame');
    expect(within(lame).getByTestId('record-MOST_RUNNER_UPS')).toHaveTextContent('Most runner-ups5 2nd places · Casey Crushers');
    expect(within(lame).getByTestId('record-LONGEST_DROUGHT')).toHaveTextContent('Longest drought7 contests without a win · Casey Crushers (2026)');
    expect(within(screen.getByTestId('record-book')).getByTestId('record-MOST_WINS_ALL_TIME')).toBeInTheDocument();
    expect(within(screen.getByTestId('record-book')).queryByTestId('record-MOST_RUNNER_UPS')).not.toBeInTheDocument();
  });

  it('shows no record book until a record is held', async () => {
    primeViewer();
    getHistorySummaryMock.mockResolvedValue(apiSuccess({ summary: SUMMARY }));

    renderChampionships('/league/BIGDAWGS/history');

    expect(await screen.findByTestId('all-years-year-2026')).toBeInTheDocument();
    await waitFor(() => expect(listRecordsMock).toHaveBeenCalled());
    expect(screen.queryByTestId('record-book')).not.toBeInTheDocument();
    expect(screen.queryByTestId('hall-of-lame')).not.toBeInTheDocument();
  });

  it('says nothing has counted yet for a league with no history', async () => {
    primeViewer();
    getHistorySummaryMock.mockResolvedValue(apiSuccess({ summary: { tiles: SUMMARY.tiles, years: [] } }));

    renderChampionships('/league/BIGDAWGS/history');

    expect(await screen.findByTestId('all-years-empty')).toHaveTextContent('Nothing has counted yet.');
  });

  it('says so when the history cannot be loaded', async () => {
    primeViewer();
    getHistorySummaryMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } } });

    renderChampionships('/league/BIGDAWGS/history');

    expect(await screen.findByTestId('all-years-error')).toBeInTheDocument();
  });
});

/** Every feature but `locked`: a league whose plan lacks them. */
function featuresWithout(...locked: PlanFeature[]): PlanFeature[] {
  return Object.values(PlanFeature).filter((feature) => !locked.includes(feature));
}

/** Free's features under the default plan settings: only its emails. */
const FREE_FEATURES = [
  PlanFeature.EMAIL_CONTEST_OPENED,
  PlanFeature.EMAIL_CONTEST_RESULTS,
];

describe('Championships › on a plan without them', () => {
  it('shows a member the championship\'s name and a short note, never a plan or where to change it, and asks the server for none of it', async () => {
    primeViewer(undefined, undefined, 'MEMBER', FREE_FEATURES);

    renderChampionships('/league/BIGDAWGS/championships/2026');

    const notice = await screen.findByTestId('plan-locked-CHAMPIONSHIP');
    expect(notice).toHaveTextContent('League championship');
    expect(notice).toHaveTextContent('This isn\'t turned on for this league.');
    expect(notice).not.toHaveTextContent(/plan/i);
    expect(screen.queryByTestId('plan-locked-CHAMPIONSHIP-change')).not.toBeInTheDocument();
    expect(getChampionshipMock).not.toHaveBeenCalled();
  });

  it('tells a commissioner it is the league\'s plan and links to changing it', async () => {
    primeViewer(undefined, undefined, 'COMMISSIONER', FREE_FEATURES);

    renderChampionships('/league/BIGDAWGS/championships/2026');

    expect(await screen.findByTestId('plan-locked-CHAMPIONSHIP')).toHaveTextContent('Your league\'s plan doesn\'t include this.');
    expect(screen.getByTestId('plan-locked-CHAMPIONSHIP-change')).toHaveAttribute('href', '/league/BIGDAWGS/admin/plan');
  });

  it('tells a commissioner the league championship is turned off, linking to League settings rather than the plan (issue 2667)', async () => {
    primeViewer(undefined, undefined, 'COMMISSIONER', featuresWithout(PlanFeature.CHAMPIONSHIP), [PlanFeature.CHAMPIONSHIP]);

    renderChampionships('/league/BIGDAWGS/championships/2026');

    const notice = await screen.findByTestId('plan-locked-CHAMPIONSHIP');
    expect(notice).toHaveTextContent('Your league has this turned off.');
    expect(notice).not.toHaveTextContent(/plan/i);
    expect(screen.getByTestId('plan-locked-CHAMPIONSHIP-settings')).toHaveAttribute('href', '/league/BIGDAWGS/admin/championships/edit');
    expect(screen.queryByTestId('plan-locked-CHAMPIONSHIP-change')).not.toBeInTheDocument();
    expect(getChampionshipMock).not.toHaveBeenCalled();
  });

  it('tells a member the cups are turned off by the commissioners, with no link (issue 2667)', async () => {
    primeViewer(undefined, undefined, 'MEMBER', featuresWithout(PlanFeature.CUP_STANDINGS, PlanFeature.TROPHY_SHELF), [PlanFeature.CUP_STANDINGS, PlanFeature.TROPHY_SHELF]);

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    expect(await screen.findByTestId('plan-locked-CUP_STANDINGS')).toHaveTextContent('This league\'s commissioners turned this off.');
    expect(screen.queryByTestId('plan-locked-CUP_STANDINGS-settings')).not.toBeInTheDocument();
    expect(listCupsMock).not.toHaveBeenCalled();
  });

  it('lists every year on a plan without past years, and shows the plan notice in place of a closed one, reading nothing of it', async () => {
    primeViewer(undefined, undefined, 'MEMBER', featuresWithout(PlanFeature.PAST_YEARS));

    renderChampionships('/league/BIGDAWGS/championships/2025');

    expect(await screen.findByTestId('plan-locked-PAST_YEARS')).toHaveTextContent('Past years');
    expect(getChampionshipMock).not.toHaveBeenCalled();
    const picker = screen.getByTestId('championships-year');
    expect(picker).toHaveValue('2025');
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['2026 · Open', '2025', '2024']);
  });

  it('shows the plan notice in place of a closed year\'s Points race on a plan without past years', async () => {
    primeViewer(undefined, undefined, 'MEMBER', featuresWithout(PlanFeature.PAST_YEARS));

    renderChampionships('/league/BIGDAWGS/championships/2025/race');

    expect(await screen.findByTestId('plan-locked-PAST_YEARS')).toHaveTextContent('Past years');
    expect(screen.queryByRole('combobox', { name: 'Cup' })).not.toBeInTheDocument();
    expect(listCupsMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('championships-year')).toHaveValue('2025');
  });

  it('locks the Trophy case\'s cups and perpetual trophies each on its own', async () => {
    primeViewer(undefined, undefined, 'MEMBER', featuresWithout(PlanFeature.CUP_STANDINGS, PlanFeature.TROPHY_SHELF));

    renderChampionships('/league/BIGDAWGS/championships/2026/trophies');

    expect(await screen.findByTestId('plan-locked-CUP_STANDINGS')).toHaveTextContent('Sports league cups');
    expect(screen.getByTestId('plan-locked-TROPHY_SHELF')).toHaveTextContent('Trophy shelf');
    expect(listCupsMock).not.toHaveBeenCalled();
    expect(listPerpetualTrophiesMock).not.toHaveBeenCalled();
  });

  it('shows a crowned cup\'s winners on any plan with cups, since cups crown on their own', async () => {
    primeViewer([CROWNED_NFL_CUP], undefined, 'MEMBER', featuresWithout(PlanFeature.TROPHY_SHELF));

    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-nfl');

    expect(await screen.findByTestId('cup-winners')).toBeInTheDocument();
  });

  it('locks the Points race and a squad\'s cup points without cups', async () => {
    primeViewer(undefined, undefined, 'MEMBER', featuresWithout(PlanFeature.CUP_STANDINGS));

    const { unmount } = renderChampionships('/league/BIGDAWGS/championships/2026/race');
    expect(await screen.findByTestId('plan-locked-CUP_STANDINGS')).toBeInTheDocument();
    unmount();
    renderChampionships('/league/BIGDAWGS/championships/2026/race/cups/cup-pga/squads/team-1');
    expect(await screen.findByTestId('plan-locked-CUP_STANDINGS')).toBeInTheDocument();
    expect(listCupsMock).not.toHaveBeenCalled();
    expect(getCupSquadPointsMock).not.toHaveBeenCalled();
  });

  it('locks All years and the record book each on its own', async () => {
    primeViewer(undefined, undefined, 'MEMBER', featuresWithout(PlanFeature.ALL_TIME_SUMMARY, PlanFeature.RECORD_BOOK));

    renderChampionships('/league/BIGDAWGS/history');

    expect(await screen.findByTestId('plan-locked-ALL_TIME_SUMMARY')).toHaveTextContent('All years');
    expect(screen.getByTestId('plan-locked-RECORD_BOOK')).toHaveTextContent('Record book');
    expect(getHistorySummaryMock).not.toHaveBeenCalled();
    expect(listRecordsMock).not.toHaveBeenCalled();
  });

  it('keeps the summary with the record book locked', async () => {
    primeViewer(undefined, undefined, 'MEMBER', featuresWithout(PlanFeature.RECORD_BOOK));
    getHistorySummaryMock.mockResolvedValue(apiSuccess({ summary: SUMMARY }));

    renderChampionships('/league/BIGDAWGS/history');

    expect(await screen.findByTestId('all-years-year-2026')).toBeInTheDocument();
    expect(screen.getByTestId('plan-locked-RECORD_BOOK')).toBeInTheDocument();
  });
});
