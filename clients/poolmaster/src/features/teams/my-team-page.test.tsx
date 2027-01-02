import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ContestStatus, ContestType, InvitationState, TeamIconKey, LeagueStatus } from '@poolmaster/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Toaster } from '@/features/shared/ui';
import { Route, Routes } from 'react-router';
import { DataMemoryRouter } from '@/test/data-memory-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { AuthProvider } from '@/features/auth/auth-provider';
import {
  apiSuccess,
  buildCurrentUser,
  buildLeague,
  buildLeagueMembership,
  buildLeagueSquad,
  buildLeagueSquadMember,
  buildMemberUser,
  getLeagueByCodeData,
  getLeagueSquadFrom,
  updateLeagueSquadData,
} from '@/features/leagues/test/fixtures';
import { getTeamIconOption } from './team-icon-catalog';
import { buildContest, buildContestEntry, buildContestSportEvent, myContestEntriesData } from '@/features/contests/test/contest-admin-fixtures';
import { buildContestResult } from '@/features/championships/test/fixtures';
import { getLeagueSquadQueryKey, type LeagueDto, type SquadDto } from '@/lib/api';
import { leagueContextReadsOfEveryLeague } from '@/features/leagues/league-cache';
import { MemberRouteGuard } from '@/routes/route-guards';
import { MyTeamEditPage } from './my-team-edit-page';
import { MyTeamPage } from './my-team-page';
import { TeamPage } from './team-page';

const createLeagueSquadMock = vi.fn();
const createSquadOwnerInvitationMock = vi.fn();
const getCurrentUserMock = vi.fn();
const getContestLeaderboardMock = vi.fn();
const getSquadYearHistoryMock = vi.fn();
const getChampionshipCalendarMock = vi.fn();
const getSquadAllTimeHistoryMock = vi.fn();
const getCurrentChampionshipYearMock = vi.fn();
const getChampionshipMock = vi.fn();
const listCupsMock = vi.fn();
const listSquadEnteredContestsMock = vi.fn();
const listSquadCountedContestsMock = vi.fn();
const getSquadLatestContestsMock = vi.fn();
const listRecordsMock = vi.fn();
const listPerpetualTrophiesMock = vi.fn();
const listMyContestEntriesMock = vi.fn();
const listCurrentContestsMock = vi.fn();
const listContestFinishedYearsMock = vi.fn();
const getLeagueByCodeMock = vi.fn();
const listLeagueMembersMock = vi.fn();
const getLeagueSquadMock = vi.fn();
const listSquadOwnerInvitationsMock = vi.fn();
const refreshTokenMock = vi.fn();
const replaceSquadOwnerMock = vi.fn();
const revokeSquadOwnerInvitationMock = vi.fn();
const updateLeagueSquadMock = vi.fn();

bindApiMocks({
  createLeagueSquad: createLeagueSquadMock,
  createSquadOwnerInvitation: createSquadOwnerInvitationMock,
  getUser: getCurrentUserMock,
  getContestLeaderboard: getContestLeaderboardMock,
  getSquadAllTimeHistory: getSquadAllTimeHistoryMock,
  getCurrentChampionshipYear: getCurrentChampionshipYearMock,
  getChampionship: getChampionshipMock,
  listCups: listCupsMock,
  getSquadYearHistory: getSquadYearHistoryMock,
  getChampionshipCalendar: getChampionshipCalendarMock,
  listSquadEnteredContests: listSquadEnteredContestsMock,
  listSquadCountedContests: listSquadCountedContestsMock,
  getSquadLatestContests: getSquadLatestContestsMock,
  listMyContestEntries: listMyContestEntriesMock,
  listCurrentContests: listCurrentContestsMock,
  listContestFinishedYears: listContestFinishedYearsMock,
  listPerpetualTrophies: listPerpetualTrophiesMock,
  listRecords: listRecordsMock,
  getLeagueByCode: getLeagueByCodeMock,
  listLeagueMembers: listLeagueMembersMock,
  getLeagueSquad: getLeagueSquadMock,
  listSquadOwnerInvitations: listSquadOwnerInvitationsMock,
  refreshToken: refreshTokenMock,
  replaceSquadOwner: replaceSquadOwnerMock,
  revokeSquadOwnerInvitation: revokeSquadOwnerInvitationMock,
  updateLeagueSquad: updateLeagueSquadMock,
});

function renderTeamRoutes(path = '/league/BIGDAWGS/team') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <DataMemoryRouter initialEntries={[path]}>
          <Routes>
            {/* As in the app: league pages render once the signed-in user has loaded. */}
            <Route element={<MemberRouteGuard />}>
              <Route element={<MyTeamPage />} path="/league/:leagueCode/team" />
              <Route element={<MyTeamEditPage />} path="/league/:leagueCode/team/edit" />
              <Route element={<TeamPage />} path="/league/:leagueCode/teams/:teamId" />
              <Route element={<div data-testid="league-home-destination" />} path="/league/:leagueCode" />
            </Route>
          </Routes>
          <Toaster />
        </DataMemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}

const coOwner = buildLeagueSquadMember({
  id: 'team-membership-2',
  userId: 'user-2',
  user: buildMemberUser({ id: 'user-2', name: 'Jordan Rivers' }),
});

const rivalTeam = buildLeagueSquad({
  id: 'team-2',
  name: 'Rival Squad',
  members: [buildLeagueSquadMember({
    id: 'team-membership-3',
    squadId: 'team-2',
    userId: 'user-3',
    user: buildMemberUser({ id: 'user-3', name: 'Riley Rival' }),
    leagueRole: 'COMMISSIONER',
  })],
});

const pendingOwnerInvite = {
  id: 'owner-invite-1',
  leagueId: 'league-1',
  squadId: 'team-1',
  email: 'pending@example.com',
  status: 'PENDING',
  canRevoke: true,
  replacementForUserId: null,
  invitedBy: 'user-1',
  inviteCode: 'owner-code-1',
  expiresAt: '2026-11-01T00:00:00.000Z',
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

function primeTeam({
  isMember = true,
  isRootAdmin = false,
  league = {},
  role = 'MEMBER',
  squadId = 'team-1',
  squads = [buildLeagueSquad(), rivalTeam],
}: {
  isMember?: boolean;
  isRootAdmin?: boolean;
  league?: Partial<LeagueDto>;
  role?: 'COMMISSIONER' | 'MEMBER';
  squadId?: string | null;
  squads?: SquadDto[];
} = {}) {
  getCurrentUserMock.mockResolvedValue(apiSuccess({ user: buildCurrentUser({ isRootAdmin }) }));
  refreshTokenMock.mockResolvedValue({ data: null });
  const context = getLeagueByCodeData(buildLeague(league), {
    membership: buildLeagueMembership({ role }),
    squadMembership: squadId ? buildLeagueSquadMember({ squadId }) : null,
  });
  getLeagueByCodeMock.mockResolvedValue(apiSuccess(isMember ? context : { ...context, membership: null }));
  getLeagueSquadMock.mockImplementation(getLeagueSquadFrom(squads));
  listLeagueMembersMock.mockResolvedValue(apiSuccess({
    members: [
      buildLeagueMembership({ id: 'm-1', userId: 'user-1', role }),
      buildLeagueMembership({ id: 'm-3', userId: 'user-3', role: 'COMMISSIONER' }),
    ],
  }));
  listSquadOwnerInvitationsMock.mockResolvedValue(apiSuccess({ invitations: [] }));
  listSquadEnteredContestsMock.mockResolvedValue(apiSuccess({ contests: [] }));
  getSquadLatestContestsMock.mockResolvedValue(apiSuccess({ contests: [], hasMore: false }));
  listCurrentContestsMock.mockResolvedValue(apiSuccess({ contests: [] }));
  listMyContestEntriesMock.mockResolvedValue(apiSuccess(myContestEntriesData([])));
  listContestFinishedYearsMock.mockResolvedValue(apiSuccess({ years: [] }));
}

afterEach(() => {
  for (const mock of [
    createLeagueSquadMock, createSquadOwnerInvitationMock, getCurrentUserMock, getLeagueByCodeMock,
    listLeagueMembersMock, getLeagueSquadMock, listSquadOwnerInvitationsMock, refreshTokenMock,
    replaceSquadOwnerMock, revokeSquadOwnerInvitationMock, updateLeagueSquadMock,
    getContestLeaderboardMock, listMyContestEntriesMock, listCurrentContestsMock, listContestFinishedYearsMock, getSquadYearHistoryMock, getChampionshipCalendarMock, getSquadAllTimeHistoryMock, getCurrentChampionshipYearMock, getChampionshipMock, listCupsMock, listSquadEnteredContestsMock, listSquadCountedContestsMock, getSquadLatestContestsMock, listRecordsMock, listPerpetualTrophiesMock,
  ]) {
    mock.mockReset();
  }
});

describe('My team', () => {
  it('shows the viewer\'s squad by its name, says it is their team in the league with its owner count, and lists its owners and Leave league', async () => {
    primeTeam();

    renderTeamRoutes();

    const identity = await screen.findByTestId('my-team-identity');
    expect(identity).toHaveTextContent('Casey Crushers');
    expect(identity).toHaveTextContent('Your team in Big Dawgs · 1 owner');
    expect(within(screen.getByTestId('my-team-owners')).getByText('Casey Commissioner')).toBeInTheDocument();
    expect(screen.getByTestId('leave-league-section')).toBeInTheDocument();
  });

  it('labels the team name-and-icon button Edit team, so it does not read as editing the account, and opens the team edit page', async () => {
    primeTeam();

    renderTeamRoutes();

    const edit = await screen.findByTestId('my-team-edit');
    expect(edit).toHaveTextContent(/^Edit team$/);
    expect(edit).toHaveAttribute('href', '/league/BIGDAWGS/team/edit');
  });

  it('offers no link to the league\'s All years page, which is about the league, not this team', async () => {
    primeTeam();

    renderTeamRoutes();

    await screen.findByTestId('my-team-identity');
    expect(screen.queryByTestId('my-team-history-link')).not.toBeInTheDocument();
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).not.toContain('/league/BIGDAWGS/history');
  });

  it('shows the way to the team\'s trophies and history before its owners, then Leave league last', async () => {
    primeTeam();

    renderTeamRoutes();

    const history = await screen.findByTestId('team-history-link');
    expect(history).toHaveTextContent('Trophies and history');
    expect(history).toHaveAttribute('href', '/league/BIGDAWGS/history/teams/team-1');
    const owners = screen.getByTestId('my-team-owners');
    const leave = screen.getByTestId('leave-league-section');
    expect(history.compareDocumentPosition(owners) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(owners.compareDocumentPosition(leave) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('makes the team read-only while the league is inactive', async () => {
    primeTeam({ league: { status: LeagueStatus.INACTIVE } });

    renderTeamRoutes();

    expect(await screen.findByTestId('my-team-league-inactive')).toBeInTheDocument();
    expect(screen.getByTestId('my-team-edit')).toHaveTextContent('Edit team');
    expect(screen.getByTestId('my-team-edit')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('textbox', { name: 'Co-owner email' })).toBeDisabled();
  });

  it('does not offer the name-and-icon form while the viewer\'s squad is still loading, and holds the header\'s place', async () => {
    primeTeam();
    getLeagueSquadMock.mockReturnValue(new Promise(() => undefined));

    renderTeamRoutes();

    expect(await screen.findByTestId('my-team-loading')).toBeInTheDocument();
    expect(screen.getByTestId('my-team-pending-header')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByTestId('create-team-page')).not.toBeInTheDocument();
  });

  it('shows an error instead of the name-and-icon form when the viewer\'s squad fails to load', async () => {
    primeTeam();
    getLeagueSquadMock.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Teams are unavailable right now.' } },
      status: 500,
    });

    renderTeamRoutes();

    expect(await screen.findByTestId('my-team-error')).toHaveTextContent('Something went wrong. Please try again.');
    expect(screen.queryByTestId('create-team-page')).not.toBeInTheDocument();
  });

  it('shows the load-error copy with a way back to welcome when the league cannot be loaded', async () => {
    primeTeam();
    getLeagueByCodeMock.mockResolvedValue({
      error: { error: { code: 'LEAGUE_NOT_FOUND', kind: 'NOT_FOUND', message: 'League not found.' } },
      status: 404,
    });

    renderTeamRoutes();

    expect(await screen.findByRole('link', { name: 'Back to welcome' })).toHaveAttribute('href', '/welcome');
  });
});

/** Every championship, cup, history and record read there is: a team page makes none (#4122). */
const HISTORY_READS = {
  getChampionship: getChampionshipMock,
  getChampionshipCalendar: getChampionshipCalendarMock,
  getCurrentChampionshipYear: getCurrentChampionshipYearMock,
  getSquadAllTimeHistory: getSquadAllTimeHistoryMock,
  getSquadYearHistory: getSquadYearHistoryMock,
  listCups: listCupsMock,
  listPerpetualTrophies: listPerpetualTrophiesMock,
  listRecords: listRecordsMock,
  listSquadCountedContests: listSquadCountedContestsMock,
};

describe('A team page carries no history of its own', () => {
  it.each([
    ['My team', '/league/BIGDAWGS/team', 'my-team-owners', 'team-1'],
    ['another team\'s page', '/league/BIGDAWGS/teams/team-2', 'team-page-owners', 'team-2'],
  ])('shows one row to the team\'s history on %s and reads no championship, cup, trophy or record', async (_page, path, lastSection, teamId) => {
    primeTeam();

    renderTeamRoutes(path);

    expect(await screen.findByTestId(lastSection)).toBeInTheDocument();
    expect(screen.getAllByTestId('team-history-link').map((row) => row.getAttribute('href'))).toEqual([`/league/BIGDAWGS/history/teams/${teamId}`]);
    await waitFor(() => expect(getLeagueSquadMock).toHaveBeenCalled());
    expect(Object.entries(HISTORY_READS).filter(([, mock]) => mock.mock.calls.length > 0).map(([read]) => read)).toEqual([]);
  });
});

describe('My team › Your entries', () => {
  const open = buildContest({
    id: 'contest-open',
    name: 'CFP Championship Stars',
    status: ContestStatus.OPEN,
    sportEvents: [buildContestSportEvent({ startDate: '2099-11-23T12:00:00.000Z' })],
  });
  const live = buildContest({ id: 'contest-live', name: 'Week 12 Pick\'em', status: ContestStatus.ACTIVE });

  it('lists each of the team\'s current entries by entry and contest, with Edit picks on an open one and only Live, with no place, on a live one, reading no leaderboard', async () => {
    primeTeam();
    // In the API's order: Open, then Live.
    listCurrentContestsMock.mockResolvedValue(apiSuccess({ contests: [open, live] }));
    listMyContestEntriesMock.mockResolvedValue(apiSuccess(myContestEntriesData([
        buildContestEntry({ id: 'entry-open', contestId: 'contest-open', name: 'Sharks 1' }),
        buildContestEntry({ id: 'entry-live', contestId: 'contest-live', name: 'Sharks 1' }),
      ])));

    renderTeamRoutes();

    const section = within(await screen.findByTestId('my-team-your-entries'));
    expect(await section.findByText('Sharks 1 · CFP Championship Stars')).toBeInTheDocument();
    expect(screen.getByTestId('my-team-entry-entry-open-status')).toHaveTextContent(/^Submitted · closes .*Nov 23, 2099/);
    expect(section.getByRole('link', { name: 'Edit picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-open/entries/entry-open');
    expect(screen.getByTestId('my-team-entry-entry-live-status')).toHaveTextContent(/^Live$/);
    expect(screen.getByTestId('my-team-entry-entry-live')).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-live');
    // The open contest leads, as on Home.
    expect(section.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('CFP Championship Stars'),
      expect.stringContaining('Week 12 Pick'),
    ]);
    expect(getContestLeaderboardMock).not.toHaveBeenCalled();
  });

  it('offers Make week 2 picks on a live weekly contest\'s entry while week 2 takes picks', async () => {
    primeTeam();
    const survivor = { ...live, contestType: ContestType.SURVIVOR };
    // The API names the week taking picks on each entry it asks for them.
    const week2 = { contestSeasonSlotId: 'contest-slot-event-1', weekNumber: 2, status: 'DRAFT' as const };
    listCurrentContestsMock.mockResolvedValue(apiSuccess({ contests: [survivor] }));
    listMyContestEntriesMock.mockResolvedValue(apiSuccess(myContestEntriesData([{ id: 'entry-live', contestId: 'contest-live', name: 'Sharks 1', openPickSlot: week2 }])));

    renderTeamRoutes();

    const section = within(await screen.findByTestId('my-team-your-entries'));
    expect(await section.findByRole('link', { name: 'Make week 2 picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-live/entries/entry-live');
    expect(screen.getByTestId('my-team-entry-entry-live-status')).toHaveTextContent(/^Live$/);
  });

  it('offers week 2 picks only to the survivor entry still in, never to the entry already out', async () => {
    primeTeam();
    const survivor = { ...live, contestType: ContestType.SURVIVOR };
    // The API names the week taking picks on each entry it asks for them.
    const week2 = { contestSeasonSlotId: 'contest-slot-event-1', weekNumber: 2, status: 'DRAFT' as const };
    listCurrentContestsMock.mockResolvedValue(apiSuccess({ contests: [survivor] }));
    listMyContestEntriesMock.mockResolvedValue(apiSuccess(myContestEntriesData([
        { id: 'entry-in', contestId: 'contest-live', name: 'Sharks 1', openPickSlot: week2 },
        { id: 'entry-out', contestId: 'contest-live', name: 'Sharks 2', openPickSlot: null },
      ])));

    renderTeamRoutes();

    const inRow = within(await screen.findByTestId('my-team-entry-entry-in'));
    expect(await inRow.findByRole('link', { name: 'Make week 2 picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-live/entries/entry-in');
    expect(screen.queryByTestId('my-team-entry-entry-out-week-picks')).not.toBeInTheDocument();
  });

  it('asks a draft entry on an open contest to finish its picks, and says only Live for a live entry', async () => {
    primeTeam();
    // In the API's order: Open, then Live.
    listCurrentContestsMock.mockResolvedValue(apiSuccess({ contests: [open, live] }));
    listMyContestEntriesMock.mockResolvedValue(apiSuccess(myContestEntriesData([
        buildContestEntry({ id: 'entry-open', contestId: 'contest-open', name: 'Sharks 1', slots: [{ contestSeasonSlotId: 'contest-slot-event-1', status: 'DRAFT', editRefusal: 'LOCKED' as const }] }),
        buildContestEntry({ id: 'entry-live', contestId: 'contest-live', name: 'Sharks 2' }),
      ])));

    renderTeamRoutes();

    const section = within(await screen.findByTestId('my-team-your-entries'));
    expect(await section.findByRole('link', { name: 'Finish your picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-open/entries/entry-open');
    expect(screen.getByTestId('my-team-entry-entry-open-status')).toHaveTextContent(/^Not submitted · closes /);
    expect(screen.getByTestId('my-team-entry-entry-live-status')).toHaveTextContent(/^Live$/);
  });

  it('offers Edit picks, to the entry\'s pick screen, on a submitted entry while its contest still takes changes', async () => {
    primeTeam();
    listCurrentContestsMock.mockResolvedValue(apiSuccess({ contests: [open] }));
    listMyContestEntriesMock.mockResolvedValue(apiSuccess(myContestEntriesData([
        { id: 'entry-open', contestId: 'contest-open', name: 'Sharks 1', status: 'SUBMITTED' },
      ])));

    renderTeamRoutes();

    const section = within(await screen.findByTestId('my-team-your-entries'));
    expect(await section.findByRole('link', { name: 'Edit picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-open/entries/entry-open');
    expect(section.queryByRole('link', { name: 'Finish your picks' })).not.toBeInTheDocument();
  });

  it('says the entries could not load, with a retry, when the team\'s entries fail', async () => {
    primeTeam();
    // In the API's order: Open, then Live.
    listCurrentContestsMock.mockResolvedValue(apiSuccess({ contests: [open, live] }));
    listMyContestEntriesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });

    renderTeamRoutes();

    expect(await screen.findByTestId('my-team-your-entries-error')).toHaveTextContent('We couldn\'t load your entries.');
  });

  it('reads the team\'s entries again, not the contests that did load, on Try again after the entries fail', async () => {
    primeTeam();
    listCurrentContestsMock.mockResolvedValue(apiSuccess({ contests: [open] }));
    listMyContestEntriesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });

    renderTeamRoutes();
    const failed = await screen.findByTestId('my-team-your-entries-error');
    listMyContestEntriesMock.mockResolvedValue(apiSuccess(myContestEntriesData([buildContestEntry({ id: 'entry-open', contestId: 'contest-open', name: 'Sharks 1' })])));
    fireEvent.click(within(failed).getByRole('button'));

    expect(await screen.findByTestId('my-team-entry-entry-open')).toBeInTheDocument();
    expect(listCurrentContestsMock).toHaveBeenCalledTimes(1);
  });

  it('says so in one line when the team has no entry in a current contest', async () => {
    primeTeam();

    renderTeamRoutes();

    expect(await screen.findByTestId('my-team-your-entries-empty')).toHaveTextContent('You have no entries in a current contest.');
  });
});

describe('My team › Past contests', () => {
  const finished = (index: number) => buildContestResult({
    contestId: `past-${String(index)}`,
    name: `Week ${String(index)} Pick'em`,
    squadFinish: { place: index, tied: false, displayPlace: String(index), points: 100 },
  });

  it('shows the latest contests the API picked for the team, with its place where it placed and none for a squares contest, and an All link when the API says there is more', async () => {
    primeTeam();
    listContestFinishedYearsMock.mockResolvedValue(apiSuccess({ years: [2026] }));
    getSquadLatestContestsMock.mockResolvedValue(apiSuccess({
      contests: [
        finished(1),
        buildContestResult({ contestId: 'squares', name: 'Big Game Squares', contestType: 'SQUARES', count: 'NOT_IN_CHAMPIONSHIP', winners: [] }),
        finished(2),
      ],
      hasMore: true,
    }));

    renderTeamRoutes();

    const section = within(await screen.findByTestId('my-team-past-contests'));
    expect(await section.findByTestId('my-team-past-contest-past-1')).toHaveAttribute('href', '/league/BIGDAWGS/contests/past-1');
    expect(section.getByTestId('my-team-past-contest-squares')).toHaveAttribute('href', '/league/BIGDAWGS/contests/squares');
    expect(section.queryByTestId('my-team-past-contest-squares-trailing')).not.toBeInTheDocument();
    expect(section.getByTestId('my-team-past-contest-past-2-trailing')).toHaveTextContent('2nd');
    expect(section.getByTestId('my-team-past-contests-all')).toHaveAttribute('href', '/league/BIGDAWGS/team?past=all');
    expect(getSquadLatestContestsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-1' } }));
  });

  it('lists the latest contests in the order the API sends them, across years, without reading a year\'s list itself', async () => {
    primeTeam();
    listContestFinishedYearsMock.mockResolvedValue(apiSuccess({ years: [2026, 2025] }));
    getSquadLatestContestsMock.mockResolvedValue(apiSuccess({ contests: [finished(1), finished(7), finished(8)], hasMore: true }));

    renderTeamRoutes();

    const section = within(await screen.findByTestId('my-team-past-contests'));
    await section.findByTestId('my-team-past-contest-past-8');
    expect(section.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('Week 1 Pick'),
      expect.stringContaining('Week 7 Pick'),
      expect.stringContaining('Week 8 Pick'),
    ]);
    expect(listSquadEnteredContestsMock).not.toHaveBeenCalled();
  });

  it('opens the full list at the year and contest a final contest\'s breadcrumb named, with a season picker and no All link', async () => {
    primeTeam();
    listContestFinishedYearsMock.mockResolvedValue(apiSuccess({ years: [2026, 2025] }));
    listSquadEnteredContestsMock.mockResolvedValue(apiSuccess({ contests: [finished(1), finished(2), finished(3), finished(4)] }));

    renderTeamRoutes('/league/BIGDAWGS/team?past=all&pastYear=2025&focus=past-4');

    const section = within(await screen.findByTestId('my-team-past-contests'));
    expect(await section.findByTestId('my-team-past-contest-past-4')).toHaveAttribute('data-highlighted', 'true');
    expect(section.queryByTestId('my-team-past-contests-all')).not.toBeInTheDocument();
    expect(section.getByTestId('my-team-past-contests-year')).toBeInTheDocument();
    expect(listSquadEnteredContestsMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1', squadId: 'team-1' },
      query: { year: 2025 },
    }));
    expect(getSquadLatestContestsMock).not.toHaveBeenCalled();
  });

  it('reads another year when one is picked in the full list, dropping the contest it was focused on', async () => {
    primeTeam();
    listContestFinishedYearsMock.mockResolvedValue(apiSuccess({ years: [2026, 2025] }));
    listSquadEnteredContestsMock.mockImplementation(({ query }: { query: { year: number } }) => apiSuccess({
      contests: query.year === 2026 ? [finished(1)] : [finished(4)],
    }));

    renderTeamRoutes('/league/BIGDAWGS/team?past=all&pastYear=2025&focus=past-4');

    const section = within(await screen.findByTestId('my-team-past-contests'));
    expect(await section.findByTestId('my-team-past-contest-past-4')).toHaveAttribute('data-highlighted', 'true');
    fireEvent.change(section.getByRole('combobox', { name: 'Season' }), { target: { value: '2026' } });

    expect(await section.findByTestId('my-team-past-contest-past-1')).not.toHaveAttribute('data-highlighted', 'true');
    expect(section.queryByTestId('my-team-past-contest-past-4')).not.toBeInTheDocument();
  });

  it('says the past contests could not load, with a retry, when the finished years fail', async () => {
    primeTeam();
    listContestFinishedYearsMock.mockResolvedValueOnce({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });
    listContestFinishedYearsMock.mockResolvedValue(apiSuccess({ years: [] }));

    renderTeamRoutes();

    const error = await screen.findByTestId('my-team-past-contests-error');
    expect(error).toHaveTextContent("We couldn't load your past contests.");
    fireEvent.click(within(error).getByRole('button'));

    expect(await screen.findByTestId('my-team-past-contests-empty')).toBeInTheDocument();
  });

  it('says the latest contests could not load, with a retry', async () => {
    primeTeam();
    listContestFinishedYearsMock.mockResolvedValue(apiSuccess({ years: [2026] }));
    getSquadLatestContestsMock.mockResolvedValueOnce({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });
    getSquadLatestContestsMock.mockResolvedValue(apiSuccess({ contests: [finished(1)], hasMore: false }));

    renderTeamRoutes();

    const error = await screen.findByTestId('my-team-past-contests-error');
    expect(error).toHaveTextContent("We couldn't load your past contests.");
    fireEvent.click(within(error).getByRole('button'));

    expect(await screen.findByTestId('my-team-past-contest-past-1')).toBeInTheDocument();
  });

  it('names the year whose contests could not load in the full list, with a retry', async () => {
    primeTeam();
    listContestFinishedYearsMock.mockResolvedValue(apiSuccess({ years: [2026] }));
    listSquadEnteredContestsMock.mockResolvedValueOnce({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });
    listSquadEnteredContestsMock.mockResolvedValue(apiSuccess({ contests: [finished(1)] }));

    renderTeamRoutes('/league/BIGDAWGS/team?past=all');

    const error = await screen.findByTestId('my-team-past-contests-error');
    expect(error).toHaveTextContent("We couldn't load the contests finished in 2026.");
    fireEvent.click(within(error).getByRole('button'));

    expect(await screen.findByTestId('my-team-past-contest-past-1')).toBeInTheDocument();
  });

  it('says so in one line, with no All link, before the league has finished a contest', async () => {
    primeTeam();

    renderTeamRoutes();

    expect(await screen.findByTestId('my-team-past-contests-empty')).toHaveTextContent('No finished contests yet.');
    expect(screen.queryByTestId('my-team-past-contests-all')).not.toBeInTheDocument();
  });

  it('offers no All link when the API says the latest few are every contest the team finished', async () => {
    primeTeam();
    listContestFinishedYearsMock.mockResolvedValue(apiSuccess({ years: [2026] }));
    getSquadLatestContestsMock.mockResolvedValue(apiSuccess({ contests: [finished(1), finished(2)], hasMore: false }));

    renderTeamRoutes();

    expect(await screen.findByTestId('my-team-past-contest-past-2')).toBeInTheDocument();
    expect(screen.queryByTestId('my-team-past-contests-all')).not.toBeInTheDocument();
  });
});

describe('My team › Team icon in the heading', () => {
  it("draws the viewer's team icon in its own colour, not the avatar's default yellow", async () => {
    primeTeam();

    renderTeamRoutes();

    const icon = await screen.findByLabelText('Casey Crushers icon');
    expect(icon).toHaveClass(`team-icon-theme-${getTeamIconOption(buildLeagueSquad().iconKey).theme}`);
    expect(icon).not.toHaveClass('bg-primary/10');
  });

  it("draws another team's icon in its own colour on that team's page", async () => {
    primeTeam();

    renderTeamRoutes('/league/BIGDAWGS/teams/team-2');

    const icon = await screen.findByLabelText('Rival Squad icon');
    expect(icon).toHaveClass(`team-icon-theme-${getTeamIconOption(rivalTeam.iconKey).theme}`);
    expect(icon).not.toHaveClass('bg-primary/10');
  });
});

describe('My team › Create team', () => {
  it('creates the member\'s squad with the name and icon they chose, in one request, then shows it', async () => {
    primeTeam({ role: 'COMMISSIONER', squadId: null, squads: [] });
    createLeagueSquadMock.mockImplementation(() => {
      // Once the team exists, the league context names it as the viewer's own.
      primeTeam({ role: 'COMMISSIONER', squads: [buildLeagueSquad({ name: 'Ocean Winkers' })] });
      return Promise.resolve(apiSuccess(updateLeagueSquadData(buildLeagueSquad({ name: 'Ocean Winkers' }))));
    });

    renderTeamRoutes();

    expect(await screen.findByRole('heading', { name: 'Create your team' })).toBeInTheDocument();
    const name = screen.getByRole('textbox', { name: /^Your team name/ });
    expect(name).toHaveValue('');
    fireEvent.change(name, { target: { value: 'Ocean Winkers' } });
    fireEvent.click(screen.getByTestId('create-team-iconKey-toggle'));
    fireEvent.click(screen.getByTestId(`create-team-iconKey-${TeamIconKey.CAPTAIN_WINK_OCEAN}`));
    fireEvent.click(screen.getByRole('button', { name: 'Create team' }));

    await waitFor(() => expect(createLeagueSquadMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1' },
      body: { name: 'Ocean Winkers', iconKey: TeamIconKey.CAPTAIN_WINK_OCEAN },
    })));
    expect(await screen.findByTestId('my-team-identity')).toHaveTextContent('Ocean Winkers');
  });

  it('creates the member\'s squad with no name when they leave it blank, so the API names it after them, unique in the league', async () => {
    primeTeam({ role: 'COMMISSIONER', squadId: null, squads: [] });
    createLeagueSquadMock.mockResolvedValue(apiSuccess(updateLeagueSquadData(buildLeagueSquad({ name: 'Casey Commissioner 2' }))));

    renderTeamRoutes();

    expect(await screen.findByRole('heading', { name: 'Create your team' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create team' }));

    await waitFor(() => expect(createLeagueSquadMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1' },
      body: { iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD },
    })));
  });

  it('offers the name-and-icon form without reading any team when the viewer has none yet', async () => {
    primeTeam({ squadId: null, squads: [] });

    renderTeamRoutes();

    expect(await screen.findByTestId('create-team-page')).toBeInTheDocument();
    expect(getLeagueSquadMock).not.toHaveBeenCalled();
  });

  it('shows the reason and keeps the typed name when saving the chosen name fails', async () => {
    primeTeam({ squadId: null, squads: [] });
    createLeagueSquadMock.mockResolvedValue({
      error: { error: { code: 'SQUAD_NAME_TAKEN', kind: 'CONFLICT', message: 'Team name is already taken.' } },
    });

    renderTeamRoutes();

    fireEvent.change(await screen.findByTestId('create-team-name'), { target: { value: 'Derek Squad' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create team' }));

    expect(await screen.findByText('Someone in this league already uses that name.')).toBeInTheDocument();
    expect(screen.getByTestId('create-team-name')).toHaveValue('Derek Squad');
  });

  it('says why the member cannot choose a name while the league is inactive', async () => {
    primeTeam({ league: { status: LeagueStatus.INACTIVE }, squadId: null, squads: [] });

    renderTeamRoutes();

    expect(await screen.findByTestId('create-team-refused')).toHaveTextContent('This league is inactive, so it takes no changes until a commissioner activates it again.');
    expect(screen.getByTestId('create-team-save')).toHaveAttribute('aria-disabled', 'true');
  });

  it('tells a root admin who is not a member that they are not playing in this league, with no name-and-icon form', async () => {
    primeTeam({ isMember: false, isRootAdmin: true, squadId: null });

    renderTeamRoutes();

    expect(await screen.findByTestId('my-team-none')).toHaveTextContent("You aren't playing in this league");
    expect(screen.queryByTestId('create-team-page')).not.toBeInTheDocument();
    expect(screen.queryByTestId('leave-league-section')).not.toBeInTheDocument();
  });
});

describe('My team › Owners', () => {
  it('invites a co-owner by email, confirms it, and clears the field', async () => {
    primeTeam();
    createSquadOwnerInvitationMock.mockResolvedValue(apiSuccess({ invitation: { ...pendingOwnerInvite, email: 'friend@example.com' } }));

    renderTeamRoutes();

    const emailField = await screen.findByRole('textbox', { name: 'Co-owner email' });
    fireEvent.change(emailField, { target: { value: ' friend@example.com ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }));

    expect(await screen.findByTestId('app-toast')).toHaveTextContent(/^Co-owner invite sent to /);
    expect(createSquadOwnerInvitationMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1', squadId: 'team-1' },
      body: { email: 'friend@example.com' },
    }));
    expect(emailField).toHaveValue('');
  });

  it('says a co-owner who already has an account was added, not invited, since the API seats them at once', async () => {
    primeTeam();
    createSquadOwnerInvitationMock.mockResolvedValue(apiSuccess({ invitation: { ...pendingOwnerInvite, email: 'friend@example.com', status: InvitationState.ACCEPTED } }));

    renderTeamRoutes();

    fireEvent.change(await screen.findByRole('textbox', { name: 'Co-owner email' }), { target: { value: 'friend@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }));

    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Co-owner added: friend@example.com');
  });

  it('shows the reason and keeps the email when a co-owner invite is rejected', async () => {
    primeTeam();
    createSquadOwnerInvitationMock.mockResolvedValue({
      error: { error: { code: 'SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT', kind: 'CONFLICT', message: 'That person already belongs to this league.' } },
    });

    renderTeamRoutes();

    fireEvent.change(await screen.findByRole('textbox', { name: 'Co-owner email' }), { target: { value: 'member@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }));

    expect(await screen.findByText('That user already belongs to this league.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Co-owner email' })).toHaveValue('member@example.com');
  });

  it('replaces another owner with an invitation to the replacement email, but never offers to replace the viewer', async () => {
    primeTeam({ squads: [buildLeagueSquad({ members: [buildLeagueSquadMember(), coOwner], memberCount: 2 })] });
    replaceSquadOwnerMock.mockResolvedValue(apiSuccess({
      invitation: { ...pendingOwnerInvite, email: 'new@example.com', replacementForUserId: 'user-2' },
    }));

    renderTeamRoutes();

    await screen.findByTestId('my-team-owners');
    expect(screen.getAllByRole('button', { name: 'Replace owner' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Replace owner' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Replacement owner email' }), { target: { value: 'new@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));

    await waitFor(() => expect(replaceSquadOwnerMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1', squadId: 'team-1', userId: 'user-2' },
      body: { email: 'new@example.com' },
    })));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Replacement owner email' })).not.toBeInTheDocument());
    expect(screen.getByTestId('app-toast')).toHaveTextContent('Owner replaced. Invite sent to new@example.com');
  });

  it('says a replacement who already has an account took over, not that they were invited', async () => {
    primeTeam({ squads: [buildLeagueSquad({ members: [buildLeagueSquadMember(), coOwner], memberCount: 2 })] });
    replaceSquadOwnerMock.mockResolvedValue(apiSuccess({
      invitation: { ...pendingOwnerInvite, email: 'new@example.com', replacementForUserId: 'user-2', status: InvitationState.ACCEPTED },
    }));

    renderTeamRoutes();

    fireEvent.click(await screen.findByRole('button', { name: 'Replace owner' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Replacement owner email' }), { target: { value: 'new@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));

    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Owner replaced by new@example.com');
  });

  it('shows a failed replacement\'s reason and keeps the Replace owner form open with the email', async () => {
    primeTeam({ squads: [buildLeagueSquad({ members: [buildLeagueSquadMember(), coOwner], memberCount: 2 })] });
    replaceSquadOwnerMock.mockResolvedValue({
      error: { error: { code: 'SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT', kind: 'CONFLICT', message: 'That person is already in this league.' } },
    });

    renderTeamRoutes();

    fireEvent.click(await screen.findByRole('button', { name: 'Replace owner' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Replacement owner email' }), { target: { value: 'taken@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));

    expect(await screen.findByText('That user already belongs to this league.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Replacement owner email' })).toHaveValue('taken@example.com');
  });

  it('names each owner without their account id and words pending invites as Pending and Replacement invite', async () => {
    primeTeam();
    listSquadOwnerInvitationsMock.mockResolvedValue(apiSuccess({
      invitations: [{ ...pendingOwnerInvite, replacementForUserId: 'user-2' }],
    }));

    renderTeamRoutes();

    const invite = await screen.findByTestId('my-team-owner-invitation-owner-invite-1');
    expect(invite).toHaveTextContent('Pending · Replacement invite');
    expect(invite).not.toHaveTextContent('PENDING');
    expect(screen.getByTestId('my-team-member-user-1')).not.toHaveTextContent('user-1');
  });

  it('revokes a pending owner invite and says whose was cancelled', async () => {
    primeTeam();
    listSquadOwnerInvitationsMock.mockResolvedValue(apiSuccess({ invitations: [pendingOwnerInvite] }));
    revokeSquadOwnerInvitationMock.mockResolvedValue(apiSuccess({ invitation: { ...pendingOwnerInvite, status: 'REVOKED' } }));

    renderTeamRoutes();
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));

    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Invite for pending@example.com cancelled');
  });

  it('shows the reason when revoking a pending owner invite fails', async () => {
    primeTeam();
    listSquadOwnerInvitationsMock.mockResolvedValue(apiSuccess({ invitations: [pendingOwnerInvite] }));
    revokeSquadOwnerInvitationMock.mockResolvedValue({
      error: { error: { code: 'SQUAD_OWNER_INVITATION_NOT_PENDING', kind: 'CONFLICT', message: 'That invite was already accepted.' } },
    });

    renderTeamRoutes();

    expect(await screen.findByText('pending@example.com')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));

    expect(await screen.findByText('Only pending co-owner invitations can be revoked.')).toBeInTheDocument();
    expect(revokeSquadOwnerInvitationMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1', invitationId: 'owner-invite-1' },
    }));
  });

  it('warns that pending owner invitations could not be loaded rather than showing none', async () => {
    primeTeam();
    listSquadOwnerInvitationsMock.mockRejectedValue(new Error('Invitations unavailable'));

    renderTeamRoutes();

    expect(await screen.findByTestId('my-team-owners-invitations-error'))
      .toHaveTextContent('Owner invitations are temporarily unavailable');
  });
});

describe('My team › Edit team', () => {
  it('saves the name and icon in one request and returns to My team', async () => {
    primeTeam();
    updateLeagueSquadMock.mockResolvedValue(apiSuccess(updateLeagueSquadData(buildLeagueSquad({ name: 'Renamed' }))));

    renderTeamRoutes('/league/BIGDAWGS/team/edit');

    expect(await screen.findByTestId('edit-team-name')).toHaveValue('Casey Crushers');
    fireEvent.change(screen.getByTestId('edit-team-name'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByTestId('edit-team-iconKey-toggle'));
    fireEvent.click(screen.getByTestId(`edit-team-iconKey-${TeamIconKey.HELMET_BOLT_MIDNIGHT}`));
    fireEvent.click(screen.getByTestId('edit-team-save'));

    expect(await screen.findByTestId('my-team-page')).toBeInTheDocument();
    expect(updateLeagueSquadMock).toHaveBeenCalledTimes(1);
    expect(updateLeagueSquadMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1', squadId: 'team-1' },
      body: { name: 'Renamed', iconKey: TeamIconKey.HELMET_BOLT_MIDNIGHT },
    }));
  });

  it('re-reads the league context after a rename, so the league menu shows the new name', async () => {
    primeTeam();
    updateLeagueSquadMock.mockResolvedValue(apiSuccess(updateLeagueSquadData(buildLeagueSquad({ name: 'Renamed' }))));

    const { queryClient } = renderTeamRoutes('/league/BIGDAWGS/team/edit');
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    fireEvent.change(await screen.findByTestId('edit-team-name'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByTestId('edit-team-save'));

    await screen.findByTestId('my-team-page');
    // The request names the league by id alone, so the write names every league's context read,
    // which this league's read is one of.
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: leagueContextReadsOfEveryLeague()[0] }),
    ));
  });

  it('shows the reason and keeps the typed name and chosen icon when saving is rejected', async () => {
    primeTeam();
    updateLeagueSquadMock.mockResolvedValue({
      error: { error: { code: 'SQUAD_NAME_TAKEN', kind: 'CONFLICT', message: 'Another team in this league already uses that name.' } },
    });

    renderTeamRoutes('/league/BIGDAWGS/team/edit');

    fireEvent.change(await screen.findByTestId('edit-team-name'), { target: { value: 'Rival Squad' } });
    fireEvent.click(screen.getByTestId('edit-team-iconKey-toggle'));
    fireEvent.click(screen.getByTestId(`edit-team-iconKey-${TeamIconKey.HELMET_BOLT_MIDNIGHT}`));
    fireEvent.click(screen.getByTestId('edit-team-save'));

    expect(await screen.findByText('Someone in this league already uses that name.')).toBeInTheDocument();
    expect(screen.getByTestId('edit-team-name')).toHaveValue('Rival Squad');
    expect(screen.getByTestId('edit-team-iconKey-chosen')).toHaveTextContent(getTeamIconOption(TeamIconKey.HELMET_BOLT_MIDNIGHT).label);
  });

  it('keeps an unsaved name when the team refetches with new server data', async () => {
    primeTeam();
    const { queryClient } = renderTeamRoutes('/league/BIGDAWGS/team/edit');

    fireEvent.change(await screen.findByTestId('edit-team-name'), { target: { value: 'My draft name' } });
    getLeagueSquadMock.mockImplementation(getLeagueSquadFrom([
      buildLeagueSquad({ name: 'Renamed elsewhere' }),
      rivalTeam,
    ]));
    await queryClient.refetchQueries({ queryKey: getLeagueSquadQueryKey({ path: { id: 'league-1', squadId: 'team-1' } }) });

    await waitFor(() => expect(getLeagueSquadMock).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('edit-team-name')).toHaveValue('My draft name');
  });

  it('opens the edit form while the league is inactive with the reason shown and Save off', async () => {
    primeTeam({ league: { status: LeagueStatus.INACTIVE } });

    renderTeamRoutes('/league/BIGDAWGS/team/edit');

    expect(await screen.findByTestId('edit-team-refused')).toHaveTextContent('This league is inactive, so it takes no changes until a commissioner activates it again.');
    expect(screen.getByTestId('edit-team-save')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('edit-team-name')).toHaveValue('Casey Crushers');
  });

  it('labels the fields as the owner\'s own and goes back to My team on Cancel, saving nothing', async () => {
    primeTeam();

    renderTeamRoutes('/league/BIGDAWGS/team/edit');

    expect(await screen.findByRole('textbox', { name: 'Your team name' })).toHaveValue('Casey Crushers');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(await screen.findByTestId('my-team-page')).toBeInTheDocument();
    expect(updateLeagueSquadMock).not.toHaveBeenCalled();
  });

  it('sends the edit link back to My team when the viewer has no team yet', async () => {
    primeTeam({ squadId: null, squads: [] });

    renderTeamRoutes('/league/BIGDAWGS/team/edit');

    expect(await screen.findByTestId('create-team-page')).toBeInTheDocument();
  });
});

describe('Another team\'s page', () => {
  it('shows a member another squad and its owners read-only, marking a commissioner owner from the team read alone, with no Manage link', async () => {
    primeTeam();

    renderTeamRoutes('/league/BIGDAWGS/teams/team-2');

    expect(await screen.findByRole('heading', { level: 1, name: 'Rival Squad' })).toBeInTheDocument();
    const owners = within(screen.getByTestId('team-page-owners'));
    // A member never sees another member's account, so an owner's name is not a link.
    expect(owners.getByText('Riley Rival')).toBeInTheDocument();
    expect(owners.queryByRole('link', { name: /Riley Rival/ })).not.toBeInTheDocument();
    expect(await owners.findByText('Commissioner')).toBeInTheDocument();
    expect(screen.queryByTestId('team-page-manage')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(listLeagueMembersMock).not.toHaveBeenCalled();
  });

  it('marks an inactive team Inactive beside its owner count, and says so when nobody owns it', async () => {
    primeTeam({ squads: [buildLeagueSquad(), { ...rivalTeam, status: 'INACTIVE', members: [] }] });

    renderTeamRoutes('/league/BIGDAWGS/teams/team-2');

    expect(await screen.findByRole('heading', { level: 1, name: 'Rival Squad' })).toBeInTheDocument();
    const facts = within(screen.getByTestId('team-page-header-meta'));
    expect(facts.getByText('0 owners')).toBeInTheDocument();
    expect(facts.getByText('Inactive')).toBeInTheDocument();
    expect(screen.getByTestId('team-page-owners')).toHaveTextContent('Rival Squad has no owners.');
  });

  it('gives a commissioner a Manage link into Commissioner tools', async () => {
    primeTeam({ role: 'COMMISSIONER' });

    renderTeamRoutes('/league/BIGDAWGS/teams/team-2');

    expect(await screen.findByTestId('team-page-manage')).toHaveAttribute('href', '/league/BIGDAWGS/admin/teams/team-2');
    expect(screen.getByTestId('team-page-manage')).toHaveTextContent('Manage');
  });

  it('opens My team when the link is to the viewer\'s own team', async () => {
    primeTeam();

    renderTeamRoutes('/league/BIGDAWGS/teams/team-1');

    expect(await screen.findByTestId('my-team-identity')).toHaveTextContent('Casey Crushers');
  });

  it('says the member is not in this league when their squad does not exist, linking back to all members', async () => {
    primeTeam();

    renderTeamRoutes('/league/BIGDAWGS/teams/missing-team');

    const notFound = await screen.findByTestId('team-page-not-found');
    expect(within(notFound).getByRole('link', { name: 'All members' })).toHaveAttribute('href', '/league/BIGDAWGS/teams');
  });

  it('leads back to welcome when the league itself is not there or is not the viewer\'s, since its members page would not open either', async () => {
    primeTeam();
    getLeagueByCodeMock.mockResolvedValue({ error: { error: { code: 'LEAGUE_MEMBERSHIP_REQUIRED', kind: 'NO_ACCESS', message: 'Not a member.' } }, status: 403 });

    renderTeamRoutes('/league/BIGDAWGS/teams/team-2');

    const noAccess = await screen.findByTestId('team-page-no-access');
    expect(within(noAccess).getByRole('link', { name: 'Back to welcome' })).toHaveAttribute('href', '/welcome');
    expect(getLeagueSquadMock).not.toHaveBeenCalled();
  });

  it('reads only the team it shows, not every team in the league', async () => {
    primeTeam();

    renderTeamRoutes('/league/BIGDAWGS/teams/team-2');

    await screen.findByRole('heading', { level: 1, name: 'Rival Squad' });
    expect(getLeagueSquadMock).toHaveBeenCalledTimes(1);
    expect(getLeagueSquadMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-2' } }));
  });

  it('says the member could not be loaded, not that they left, under a placeholder header, when reading the team fails', async () => {
    primeTeam();
    getLeagueSquadMock.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Teams are unavailable right now.' } },
      status: 500,
    });

    renderTeamRoutes('/league/BIGDAWGS/teams/team-2');

    expect(await screen.findByTestId('team-page-error')).toHaveTextContent("We couldn't load this member.");
    expect(screen.getByTestId('team-page-header')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByTestId('team-page-not-found')).not.toBeInTheDocument();
  });
});
