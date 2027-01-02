import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { PlanFeature } from '@poolmaster/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { ShellNavigation } from '@/features/app-shell/navigation/shell-navigation';
import { AuthProvider } from '@/features/auth/auth-provider';
import {
  apiSuccess,
  buildCurrentUser,
  buildLeague,
  buildLeagueMembership,
  buildLeagueSquad,
  buildLeagueSquadMember,
  getLeagueByCodeData,
} from '@/features/leagues/test/fixtures';
import { buildPlanEntitlements } from '@/features/plans/test/fixtures';
import { TeamAllTimePage } from './team-all-time-page';
import { TeamYearPage } from './team-year-page';
import { TeamYearRedirect } from './team-year-redirect';
import {
  buildChampionshipCalendar,
  buildContestResult,
  buildRecurringSportLeagues,
  buildSquadAllTimeHistory,
  buildSquadChampionship,
  buildSquadCup,
  buildSquadYearHistory,
} from './test/fixtures';

const getChampionshipCalendarMock = vi.fn();
const getCurrentChampionshipYearMock = vi.fn();
const getCurrentUserMock = vi.fn();
const getLeagueByCodeMock = vi.fn();
const getSquadAllTimeHistoryMock = vi.fn();
const getSquadYearHistoryMock = vi.fn();
const listLeagueSquadNamesMock = vi.fn();
const listLeagueSquadsMock = vi.fn();
const listRecordsMock = vi.fn();
const listSquadCountedContestsMock = vi.fn();
const refreshTokenMock = vi.fn();
const mocks = [getChampionshipCalendarMock, getCurrentChampionshipYearMock, getCurrentUserMock, getLeagueByCodeMock, getSquadAllTimeHistoryMock, getSquadYearHistoryMock, listLeagueSquadNamesMock, listLeagueSquadsMock, listRecordsMock, listSquadCountedContestsMock, refreshTokenMock];

bindApiMocks({
  getChampionshipCalendar: getChampionshipCalendarMock,
  getCurrentChampionshipYear: getCurrentChampionshipYearMock,
  getLeagueByCode: getLeagueByCodeMock,
  getSquadAllTimeHistory: getSquadAllTimeHistoryMock,
  getSquadYearHistory: getSquadYearHistoryMock,
  getUser: getCurrentUserMock,
  listLeagueSquadNames: listLeagueSquadNamesMock,
  listLeagueSquads: listLeagueSquadsMock,
  listRecords: listRecordsMock,
  listSquadCountedContests: listSquadCountedContestsMock,
  refreshToken: refreshTokenMock,
});

const LEAGUE = '/league/BIGDAWGS';
const MY_YEAR = `${LEAGUE}/championships/2026/teams/team-1`;
const MY_ALL_TIME = `${LEAGUE}/history/teams/team-1`;

function LocationProbe() {
  const { pathname, search } = useLocation();
  return <div data-testid="location">{`${pathname}${search}`}</div>;
}

function renderHistory(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={[path]}>
          <LocationProbe />
          {/* The app shell draws the Championships views over every page (#4309). */}
          <ShellNavigation />
          <Routes>
            <Route element={<TeamYearRedirect />} path="/league/:leagueCode/championships/:year/teams" />
            <Route element={<TeamYearPage />} path="/league/:leagueCode/championships/:year/teams/:teamId" />
            <Route element={<TeamAllTimePage />} path="/league/:leagueCode/history/teams/:teamId" />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

function prime({ features = Object.values(PlanFeature), mySquadId = 'team-1', switchedOff = [], teams = [buildLeagueSquad(), buildLeagueSquad({ id: 'team-2', name: 'Rival Squad' })] }: {
  features?: PlanFeature[];
  mySquadId?: string | null;
  switchedOff?: PlanFeature[];
  teams?: ReturnType<typeof buildLeagueSquad>[];
} = {}) {
  getCurrentUserMock.mockResolvedValue(apiSuccess({ user: buildCurrentUser() }));
  refreshTokenMock.mockResolvedValue({ data: null });
  getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(
    buildLeague({ planEntitlements: buildPlanEntitlements({ features, switchedOff }) }),
    { membership: buildLeagueMembership(), squadMembership: mySquadId === null ? null : buildLeagueSquadMember({ squadId: mySquadId }) },
  )));
  getChampionshipCalendarMock.mockResolvedValue(apiSuccess(buildChampionshipCalendar()));
  getCurrentChampionshipYearMock.mockResolvedValue(apiSuccess({ currentYear: 2026 }));
  listLeagueSquadNamesMock.mockResolvedValue(apiSuccess({ squads: teams.map(({ id, name }) => ({ id, name })) }));
  getSquadYearHistoryMock.mockResolvedValue(apiSuccess({ squadYearHistory: buildSquadYearHistory() }));
  getSquadAllTimeHistoryMock.mockResolvedValue(apiSuccess({ squadAllTimeHistory: buildSquadAllTimeHistory() }));
  listSquadCountedContestsMock.mockResolvedValue(apiSuccess({ contests: [] }));
}

const location = () => screen.getByTestId('location').textContent;

/** Picks the other team once the picker lists it: the picker shows before the league's teams have answered. */
async function pickRival(): Promise<void> {
  await screen.findByRole('option', { name: 'Rival Squad' });
  fireEvent.change(screen.getByRole('combobox', { name: 'Team' }), { target: { value: 'team-2' } });
}
/** The team and year each read of a year asked for, in order, and no other. */
function expectYearsRead(...reads: [squadId: string, year: number][]) {
  expect(getSquadYearHistoryMock.mock.calls).toMatchObject(reads.map(([squadId, year]) => [{ path: { squadId }, query: { year } }]));
}

afterEach(() => mocks.forEach((mock) => mock.mockReset()));

describe('Team history › one year', () => {
  it('opens the Teams tab on the viewer\'s own team for the year shown, reading that team\'s year alone and nothing of All time', async () => {
    prime();

    renderHistory(`${LEAGUE}/championships/2026/teams`);

    expect(await screen.findByTestId('team-year')).toBeInTheDocument();
    expect(location()).toBe(MY_YEAR);
    expect(screen.getByTestId('championships-tab-teams')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('team-history-name')).toHaveTextContent('Casey Crushers');
    expectYearsRead(['team-1', 2026]);
    expect(getSquadAllTimeHistoryMock).not.toHaveBeenCalled();
    expect(listSquadCountedContestsMock).not.toHaveBeenCalled();
    // The team picker reads the teams' names, never the Teams page's list with every owner.
    expect(listLeagueSquadNamesMock).toHaveBeenCalledTimes(1);
    expect(listLeagueSquadsMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('team-history-view-all-time')).toHaveAttribute('href', MY_ALL_TIME);
    expect(screen.getByTestId('team-history-view-year')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('team-history-view-all-time')).not.toHaveAttribute('aria-current');
  });

  it('opens the league\'s first team for a viewer with no team', async () => {
    prime({ mySquadId: null });
    renderHistory(`${LEAGUE}/championships/2026/teams`);
    await waitFor(() => expect(location()).toBe(MY_YEAR));
  });

  it('says the league has no teams rather than opening an empty page', async () => {
    prime({ mySquadId: null, teams: [] });
    renderHistory(`${LEAGUE}/championships/2026/teams`);
    expect(await screen.findByTestId('team-history-teams-empty')).toHaveTextContent('No teams in this league yet.');
  });

  it('says the teams could not load, with a retry, for a viewer with no team', async () => {
    prime({ mySquadId: null });
    listLeagueSquadNamesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } } });
    renderHistory(`${LEAGUE}/championships/2026/teams`);
    expect(await screen.findByTestId('team-history-teams-error')).toHaveTextContent("We couldn't load the league's teams.");
  });

  it('changes the address when a team or a year is picked, keeping the other, and reads only the team and year picked', async () => {
    prime();
    renderHistory(MY_YEAR);
    await screen.findByTestId('team-year');

    await pickRival();
    await waitFor(() => expect(location()).toBe(`${LEAGUE}/championships/2026/teams/team-2`));
    fireEvent.change(screen.getByTestId('championships-year'), { target: { value: '2025' } });
    await waitFor(() => expect(location()).toBe(`${LEAGUE}/championships/2025/teams/team-2`));

    await waitFor(() => expectYearsRead(['team-1', 2026], ['team-2', 2026], ['team-2', 2025]));
  });

  it('shows the place alone in an open year, the gap and movement, the medal counts, each cup, and the contests the answer carries', async () => {
    prime();
    getSquadYearHistoryMock.mockResolvedValue(apiSuccess({ squadYearHistory: buildSquadYearHistory({
      championship: { lockedBy: null, place: buildSquadChampionship({}, { finishes: [3, 4, 5, 0, 0, 0, 0, 0, 0, 0], podiums: 12, topTens: 15, played: 17 }) },
      cups: { lockedBy: null, places: [buildSquadCup({}, { movement: 2 })] },
      contests: { areCounted: true, results: [buildContestResult({ squadFinish: { place: 2, tied: false, displayPlace: '2', points: 800 } })] },
    }) }));

    renderHistory(MY_YEAR);

    expect(await screen.findByTestId('team-year-championship')).toHaveTextContent('2nd · 180 points · 6 behind 1st');
    expect(screen.getByTestId('team-year-championship')).toHaveAttribute('href', `${LEAGUE}/championships/2026`);
    expect(within(screen.getByTestId('team-year-championship')).getByText('Up 1 place')).toBeInTheDocument();
    expect(screen.getByTestId('team-year-championship')).toHaveTextContent('▲1');
    // Every tile reads its own count, so each number here differs.
    expect(screen.getByTestId('team-year-tiles')).toHaveTextContent('1sts32nds43rds5Podiums12Top tens15Played17');
    expect(screen.getByText('Yours')).toBeInTheDocument();
    expect(screen.getByTestId('team-year-cup-cup-1')).toHaveTextContent('1st · 160 points');
    expect(within(screen.getByTestId('team-year-cup-cup-1')).getByText('Up 2 places')).toBeInTheDocument();
    expect(screen.getByTestId('team-year-cup-cup-1')).toHaveTextContent('▲2');
    expect(screen.getByTestId('team-year-cup-cup-1')).toHaveAttribute('href', `${LEAGUE}/championships/2026/race/cups/cup-1/squads/team-1`);
    expect(screen.getByTestId('team-year-contests-heading')).toHaveTextContent('Contests Casey Crushers played in 2026');
    expect(screen.getByTestId('team-year-contest-contest-1')).toHaveTextContent('2 · 80 pts');
  });

  it('shows "3rd of 14" and no movement in a closed year', async () => {
    prime();
    getSquadYearHistoryMock.mockResolvedValue(apiSuccess({ squadYearHistory: buildSquadYearHistory({
      year: 2025,
      isOver: true,
      championship: { lockedBy: null, place: buildSquadChampionship({ isOver: true, squadCount: 14 }, { position: 3, displayPosition: '3', movement: null }) },
      cups: { lockedBy: null, places: [buildSquadCup({ squadCount: 14, status: 'CROWNED' }, { position: 3, trophy: 'THIRD', movement: null })] },
    }) }));

    renderHistory(`${LEAGUE}/championships/2025/teams/team-1`);

    expect(await screen.findByTestId('team-year-championship')).toHaveTextContent('3rd of 14');
    expect(screen.getByTestId('team-year-championship')).not.toHaveTextContent(/[▲▼–]/);
    expect(screen.getByTestId('team-year-cup-cup-1')).toHaveTextContent('3rd of 14');
    expect(screen.getByTestId('team-year-cup-cup-1')).not.toHaveTextContent('–');
    expect(screen.getByTestId('team-year-contests-empty')).toHaveTextContent("Casey Crushers didn't place in a counted contest in 2025.");
  });

  it('narrows the contests to one place from the address or a tap on its matrix row, reading them then, and shows them all again', async () => {
    prime();
    renderHistory(MY_YEAR);

    fireEvent.click(await screen.findByTestId('championship-standings-finish-2-team-1'));

    await waitFor(() => expect(location()).toBe(`${MY_YEAR}?place=2`));
    expect(screen.getByTestId('team-year-contests-heading')).toHaveTextContent('Contests Casey Crushers finished 2nd in 2026');
    await waitFor(() => expect(listSquadCountedContestsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-1' }, query: { year: 2026, place: 2 } })));
    fireEvent.click(screen.getByTestId('team-year-contests-clear'));
    await waitFor(() => expect(location()).toBe(MY_YEAR));
    expect(screen.getByTestId('team-year-contests-heading')).toHaveTextContent('Contests Casey Crushers played in 2026');
  });

  it('says one place\'s contests could not load, keeping the rest of the year', async () => {
    prime();
    listSquadCountedContestsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } } });

    renderHistory(`${MY_YEAR}?place=1`);

    expect(await screen.findByTestId('team-year-contests-section-error')).toHaveTextContent("We couldn't load this team's contests.");
    expect(screen.getByTestId('team-year-championship')).toBeInTheDocument();
  });

  it('shows each section with one line when the team is in nothing yet', async () => {
    prime();
    getSquadYearHistoryMock.mockResolvedValue(apiSuccess({ squadYearHistory: buildSquadYearHistory({ championship: { lockedBy: null, place: null }, cups: { lockedBy: null, places: [] } }) }));

    renderHistory(MY_YEAR);

    expect(await screen.findByTestId('team-year-championship-none')).toBeInTheDocument();
    expect(screen.getByTestId('team-year-cups-none')).toBeInTheDocument();
    expect(screen.getByTestId('team-year-contests-empty')).toHaveTextContent("Casey Crushers hasn't placed in a counted contest in 2026 yet.");
  });

  it('greys the championship as switched off and the cups as not in the plan, and lists the team\'s contests without a word of counting', async () => {
    prime({ features: [], switchedOff: [PlanFeature.CHAMPIONSHIP] });
    getSquadYearHistoryMock.mockResolvedValue(apiSuccess({ squadYearHistory: buildSquadYearHistory({
      championship: { lockedBy: PlanFeature.CHAMPIONSHIP, place: null },
      cups: { lockedBy: PlanFeature.CUP_STANDINGS, places: [] },
      contests: { areCounted: false, results: [
        buildContestResult({ count: 'NOT_COUNTED', squadFinish: { place: 2, tied: false, displayPlace: '2', points: 800 } }),
        buildContestResult({ contestId: 'contest-2', count: 'NOT_IN_CHAMPIONSHIP' }),
        buildContestResult({ contestId: 'contest-3', count: 'NO_RESULT', winners: [] }),
      ] },
    }) }));

    renderHistory(`${LEAGUE}/championships/2026/teams`);

    expect(await screen.findByTestId('plan-locked-CHAMPIONSHIP')).toHaveTextContent('has this turned off');
    expect(screen.getByTestId('plan-locked-CUP_STANDINGS')).toBeInTheDocument();
    const contests = screen.getByTestId('team-year-contests');
    expect(contests).toHaveTextContent('2nd');
    expect(contests).toHaveTextContent('No result');
    expect(contests).not.toHaveTextContent(/count|championship|pts/i);
  });

  it('says a league with no championship has no finished contest for the team, without a word of counting', async () => {
    prime();
    getSquadYearHistoryMock.mockResolvedValue(apiSuccess({ squadYearHistory: buildSquadYearHistory({ championship: { lockedBy: PlanFeature.CHAMPIONSHIP, place: null }, contests: { areCounted: false, results: [] } }) }));

    renderHistory(MY_YEAR);

    expect(await screen.findByTestId('team-year-contests-empty')).toHaveTextContent("Casey Crushers hasn't finished a contest in 2026.");
  });

  it('shows the past years notice in place of a closed year the plan leaves out, reading nothing of it', async () => {
    prime({ features: Object.values(PlanFeature).filter((feature) => feature !== PlanFeature.PAST_YEARS) });

    renderHistory(`${LEAGUE}/championships/2025/teams/team-1`);

    expect(await screen.findByTestId('plan-locked-PAST_YEARS')).toBeInTheDocument();
    expect(getSquadYearHistoryMock).not.toHaveBeenCalled();
  });

  it('says the year could not load rather than showing an empty one, with the team picker still there', async () => {
    prime();
    getSquadYearHistoryMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } } });

    renderHistory(MY_YEAR);

    expect(await screen.findByTestId('team-year-error')).toHaveTextContent("We couldn't load this team's year.");
    expect(screen.getByTestId('team-history-picker')).toHaveValue('team-1');
  });
});

describe('Team history › All time', () => {
  it('shows the medals, each trophy opening where it was won, and each year it placed in opening that year\'s page, reading no year and no record book', async () => {
    prime();

    renderHistory(MY_ALL_TIME);

    expect(await screen.findByTestId('team-history-medals')).toHaveTextContent('Contest 1sts4Contest 2nds2Contest 3rds1Contest top 10s9');
    expect(screen.getByTestId('team-history-medals-scope')).toHaveTextContent('All contests');
    expect(screen.getByTestId('team-history-trophy-2025-championship')).toHaveTextContent('2025 Derek\'s Pool CupRunner-up');
    expect(screen.getByTestId('team-history-trophy-2025-championship')).toHaveAttribute('href', `${LEAGUE}/championships/2025`);
    expect(screen.getByTestId('team-history-trophy-2025-cup-nfl')).toHaveAttribute('href', `${LEAGUE}/championships/2025/race/cups/cup-nfl`);
    const year = screen.getByTestId('team-history-year-2025');
    expect(year).toHaveTextContent('Championship 2nd of 12 · 2025 NFL Cup champion');
    expect(year).toHaveAttribute('href', `${LEAGUE}/championships/2025/teams/team-1`);
    expect(screen.getByTestId('championships-tab-teams')).toHaveAttribute('aria-current', 'true');
    await waitFor(() => expect(screen.getByTestId('team-history-view-year')).toHaveAttribute('href', MY_YEAR));
    expect(screen.getByTestId('team-history-view-all-time')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('team-history-view-year')).not.toHaveAttribute('aria-current');
    expect(getSquadYearHistoryMock).not.toHaveBeenCalled();
    expect(listRecordsMock).not.toHaveBeenCalled();
    await waitFor(() => expect(listLeagueSquadNamesMock).toHaveBeenCalledTimes(1));
    expect(listLeagueSquadsMock).not.toHaveBeenCalled();
  });

  it('opens another team\'s All time from the picker, reading that team', async () => {
    prime();
    renderHistory(MY_ALL_TIME);

    await pickRival();

    await waitFor(() => expect(location()).toBe(`${LEAGUE}/history/teams/team-2`));
    await waitFor(() => expect(getSquadAllTimeHistoryMock).toHaveBeenLastCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-2' } })));
  });

  it('shows the records the API says the team holds, with when it set each', async () => {
    prime();
    getSquadAllTimeHistoryMock.mockResolvedValue(apiSuccess({ squadAllTimeHistory: buildSquadAllTimeHistory({ records: { lockedBy: null, held: [
      { type: 'MOST_WINS_IN_A_YEAR', value: 4, holdings: [{ year: 2024, contestName: null }] },
      { type: 'BIGGEST_FIELD_WON', value: 48, holdings: [{ year: 2025, contestName: 'Masters Pick 6' }] },
    ] } }) }));

    renderHistory(MY_ALL_TIME);

    expect(await screen.findByTestId('team-history-record-MOST_WINS_IN_A_YEAR')).toHaveTextContent('Most wins in a year4 wins · 2024');
    expect(screen.getByTestId('team-history-record-BIGGEST_FIELD_WON')).toHaveTextContent('Biggest field won48 entries · Masters Pick 6 (2025)');
  });

  it('puts each perpetual trophy plate the API names in the trophy case, in the API\'s order', async () => {
    prime();
    const trophy = { templateId: '11111111-1111-4111-8111-111111111111', slotDefinitionIds: [], name: 'Super Bowl Squares', sportLeagueName: 'NFL', contestType: 'SQUARES' as const };
    const winners = [{ squadId: 'team-1', squadName: 'Casey Crushers', squadIconKey: 'CAPTAIN_SMILE_FIELD' as const }];
    getSquadAllTimeHistoryMock.mockResolvedValue(apiSuccess({ squadAllTimeHistory: buildSquadAllTimeHistory({ trophyCase: { ...buildSquadAllTimeHistory().trophyCase, trophies: [], plates: [
      { trophy, plate: { seasonId: 'season-2025', seasonName: '2025', year: 2025, winners } },
      { trophy, plate: { seasonId: 'season-2023', seasonName: '2023', year: 2023, winners } },
    ] } }) }));

    renderHistory(MY_ALL_TIME);

    await screen.findByTestId('team-history-trophies');
    expect(screen.getAllByTestId(/^team-history-plate-/).map((row) => row.textContent)).toEqual(['2025 Super Bowl Squares (NFL)', '2023 Super Bowl Squares (NFL)']);
    expect(screen.queryByTestId('team-history-trophies-none')).not.toBeInTheDocument();
  });

  it('shows the first recurring contest Season by Season, and another when it is picked under its sport league', async () => {
    prime();
    getSquadAllTimeHistoryMock.mockResolvedValue(apiSuccess({ squadAllTimeHistory: buildSquadAllTimeHistory({ recurringContests: { lockedBy: null, sportLeagues: buildRecurringSportLeagues() } }) }));

    renderHistory(MY_ALL_TIME);

    const picker = await screen.findByTestId('recurring-history-picker');
    expect(picker).toHaveDisplayValue('Masters Tiered: 1 golfer per tier');
    const masters = screen.getByTestId('recurring-history-contest-contest-masters-26');
    expect(masters).toHaveTextContent('T1');
    expect(masters).toHaveTextContent('of 12 entries');
    expect(masters).toHaveAttribute('href', `${LEAGUE}/contests/contest-masters-26`);
    expect(screen.getByTestId('recurring-history-contest-contest-masters-25')).toHaveTextContent('of 1 entry');
    expect(screen.getByTestId('recurring-history-season-00000000-0000-4000-8000-000000000403-did-not-play')).toHaveTextContent('2024Did not play');
    expect(within(picker).getAllByRole('group').map((group) => group.getAttribute('label'))).toEqual(['PGA Tour', 'NFL']);

    fireEvent.change(picker, { target: { value: within(picker).getByRole<HTMLOptionElement>('option', { name: 'NFL Playoffs Bracket' }).value } });

    expect(await screen.findByTestId('recurring-history-contest-contest-bracket-26')).toHaveTextContent('2nd');
    expect(screen.queryByTestId('recurring-history-contest-contest-masters-26')).not.toBeInTheDocument();
  });

  it('shows every section with one line for a team with nothing yet', async () => {
    prime();
    getSquadAllTimeHistoryMock.mockResolvedValue(apiSuccess({ squadAllTimeHistory: buildSquadAllTimeHistory({
      trophyCase: { ...buildSquadAllTimeHistory().trophyCase, trophies: [] },
      years: { lockedBy: null, placed: [] },
    }) }));

    renderHistory(MY_ALL_TIME);

    expect(await screen.findByTestId('team-history-trophies-none')).toHaveTextContent('No trophies yet.');
    expect(screen.getByTestId('recurring-history-none')).toBeInTheDocument();
    expect(screen.getByTestId('team-history-records-none')).toHaveTextContent('No records held yet.');
    expect(screen.getByTestId('team-history-years-none')).toBeInTheDocument();
  });

  it('greys each section the API says is locked under its own name, and shows none of them missing', async () => {
    prime({ features: [], switchedOff: [PlanFeature.TROPHY_SHELF] });
    getSquadAllTimeHistoryMock.mockResolvedValue(apiSuccess({ squadAllTimeHistory: buildSquadAllTimeHistory({
      trophyCase: { lockedBy: PlanFeature.TROPHY_SHELF, medals: null, trophies: [], plates: [] },
      recurringContests: { lockedBy: PlanFeature.TROPHY_SHELF, sportLeagues: [] },
      records: { lockedBy: PlanFeature.RECORD_BOOK, held: [] },
      years: { lockedBy: PlanFeature.PAST_YEARS, placed: [] },
    }) }));

    renderHistory(MY_ALL_TIME);

    const [trophies, recurring] = await screen.findAllByTestId('plan-locked-TROPHY_SHELF');
    expect(trophies).toHaveTextContent('Trophy case');
    expect(trophies).toHaveTextContent('has this turned off');
    expect(recurring).toHaveTextContent('Contests run every Season');
    expect(screen.getByTestId('plan-locked-RECORD_BOOK')).toHaveTextContent('Records');
    expect(screen.getByTestId('plan-locked-PAST_YEARS')).toHaveTextContent('All years');
  });

  it('locks the records under their own name by the plan feature the API names for them', async () => {
    prime();
    getSquadAllTimeHistoryMock.mockResolvedValue(apiSuccess({ squadAllTimeHistory: buildSquadAllTimeHistory({ records: { lockedBy: PlanFeature.PAST_YEARS, held: [] } }) }));

    renderHistory(MY_ALL_TIME);

    expect(await screen.findByTestId('plan-locked-PAST_YEARS')).toHaveTextContent('Records');
    expect(screen.queryByTestId('plan-locked-RECORD_BOOK')).not.toBeInTheDocument();
  });

  it('leads back to Welcome from a league that is not there', async () => {
    prime();
    getLeagueByCodeMock.mockResolvedValue({ error: { error: { code: 'LEAGUE_NOT_FOUND', kind: 'NOT_FOUND', message: 'Gone' } }, response: { status: 404 } });

    renderHistory(MY_ALL_TIME);

    expect(await screen.findByTestId('team-all-time-page-not-found-back')).toHaveAttribute('href', '/welcome');
    expect(getSquadAllTimeHistoryMock).not.toHaveBeenCalled();
  });

  it('says the history could not load, with a retry', async () => {
    prime();
    getSquadAllTimeHistoryMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } } });

    renderHistory(MY_ALL_TIME);

    expect(await screen.findByTestId('team-history-error')).toHaveTextContent("We couldn't load this team's trophies and past years.");
  });

  it('offers no year view in a league with no championship year', async () => {
    prime();
    getCurrentChampionshipYearMock.mockResolvedValue(apiSuccess({ currentYear: null }));

    renderHistory(MY_ALL_TIME);

    expect(await screen.findByTestId('team-history-medals')).toBeInTheDocument();
    expect(screen.queryByTestId('team-history-view-year')).not.toBeInTheDocument();
  });
});
