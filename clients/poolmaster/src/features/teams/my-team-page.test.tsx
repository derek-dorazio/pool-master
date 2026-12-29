import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ContestStatus, ContestType, PlanFeature, TeamIconKey, LeagueStatus } from '@poolmaster/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Toaster } from '@/features/shared/ui';
import { MemoryRouter, Route, Routes } from 'react-router';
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
import { buildContestResult, buildSquadChampionship, buildSquadCup, buildSquadHistory, buildSquadYear, buildChampionshipCalendar, buildRecurringSportLeagues } from '@/features/championships/test/fixtures';
import { buildPlanEntitlements } from '@/features/plans/test/fixtures';
import { getLeagueByCodeQueryKey, getLeagueSquadQueryKey, type LeagueDto, type SquadDto } from '@/lib/api';
import { MemberRouteGuard } from '@/routes/route-guards';
import { MyTeamEditPage } from './my-team-edit-page';
import { MyTeamPage } from './my-team-page';
import { TeamPage } from './team-page';

const createLeagueSquadMock = vi.fn();
const createSquadOwnerInvitationMock = vi.fn();
const getCurrentUserMock = vi.fn();
const getContestLeaderboardMock = vi.fn();
const getSquadYearMock = vi.fn();
const getChampionshipCalendarMock = vi.fn();
const getSquadHistoryMock = vi.fn();
const getSquadRecurringContestsMock = vi.fn();
const listSquadEnteredContestsMock = vi.fn();
const listSquadCountedContestsMock = vi.fn();
const getSquadLatestContestsMock = vi.fn();
const listRecordsMock = vi.fn();
const listPerpetualTrophiesMock = vi.fn();
const listMyContestEntriesMock = vi.fn();
const listContestsMock = vi.fn();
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
  getSquadHistory: getSquadHistoryMock,
  getSquadRecurringContests: getSquadRecurringContestsMock,
  getSquadYear: getSquadYearMock,
  getChampionshipCalendar: getChampionshipCalendarMock,
  listSquadEnteredContests: listSquadEnteredContestsMock,
  listSquadCountedContests: listSquadCountedContestsMock,
  getSquadLatestContests: getSquadLatestContestsMock,
  listMyContestEntries: listMyContestEntriesMock,
  listContests: listContestsMock,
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
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={[path]}>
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
        </MemoryRouter>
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
  getSquadYearMock.mockResolvedValue(apiSuccess({ squadYear: buildSquadYear({ championship: null, cups: [] }) }));
  getChampionshipCalendarMock.mockResolvedValue(apiSuccess(buildChampionshipCalendar()));
  listSquadEnteredContestsMock.mockResolvedValue(apiSuccess({ contests: [] }));
  listSquadCountedContestsMock.mockResolvedValue(apiSuccess({ contests: [] }));
  getSquadLatestContestsMock.mockResolvedValue(apiSuccess({ contests: [], hasMore: false }));
  getSquadHistoryMock.mockResolvedValue(apiSuccess({ squadHistory: buildSquadHistory({ medals: { firsts: 0, seconds: 0, thirds: 0, topTens: 0 }, trophies: [], years: [] }) }));
  listRecordsMock.mockResolvedValue(apiSuccess({ records: [] }));
  getSquadRecurringContestsMock.mockResolvedValue(apiSuccess({ sportLeagues: [] }));
  listPerpetualTrophiesMock.mockResolvedValue(apiSuccess({ trophies: [] }));
  listContestsMock.mockResolvedValue(apiSuccess({ contests: [] }));
  listMyContestEntriesMock.mockResolvedValue(apiSuccess(myContestEntriesData([])));
  listContestFinishedYearsMock.mockResolvedValue(apiSuccess({ years: [] }));
}

afterEach(() => {
  for (const mock of [
    createLeagueSquadMock, createSquadOwnerInvitationMock, getCurrentUserMock, getLeagueByCodeMock,
    listLeagueMembersMock, getLeagueSquadMock, listSquadOwnerInvitationsMock, refreshTokenMock,
    replaceSquadOwnerMock, revokeSquadOwnerInvitationMock, updateLeagueSquadMock,
    getContestLeaderboardMock, listMyContestEntriesMock, listContestsMock, listContestFinishedYearsMock, getSquadYearMock, getChampionshipCalendarMock, getSquadHistoryMock, getSquadRecurringContestsMock, listSquadEnteredContestsMock, listSquadCountedContestsMock, getSquadLatestContestsMock, listRecordsMock, listPerpetualTrophiesMock,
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

  it('shows the team\'s season results before its owners, then Leave league last', async () => {
    primeTeam();

    renderTeamRoutes();

    const season = await screen.findByTestId('squad-history');
    const owners = screen.getByTestId('my-team-owners');
    const leave = screen.getByTestId('leave-league-section');
    expect(season.compareDocumentPosition(owners) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
      error: { error: { code: 'INTERNAL_ERROR', message: 'Teams are unavailable right now.' } },
      status: 500,
    });

    renderTeamRoutes();

    expect(await screen.findByTestId('my-team-error')).toHaveTextContent('Something went wrong. Please try again.');
    expect(screen.queryByTestId('create-team-page')).not.toBeInTheDocument();
  });

  it('shows the load-error copy with a way back to welcome when the league cannot be loaded', async () => {
    primeTeam();
    getLeagueByCodeMock.mockResolvedValue({
      error: { error: { code: 'LEAGUE_NOT_FOUND', message: 'League not found.' } },
      status: 404,
    });

    renderTeamRoutes();

    expect(await screen.findByRole('link', { name: 'Back to welcome' })).toHaveAttribute('href', '/welcome');
  });
});

describe('My team › Your entries', () => {
  const open = buildContest({
    id: 'contest-open',
    name: 'CFP Championship Stars',
    status: ContestStatus.OPEN,
    sportEvents: [buildContestSportEvent({ startDate: '2099-11-23T12:00:00.000Z' })],
  });
  const live = buildContest({ id: 'contest-live', name: 'Week 12 Pick\'em', status: ContestStatus.ACTIVE, entryCount: 14 });

  it('lists each of the team\'s current entries by entry and contest, with Edit picks on an open one and its place on a live one, reading no leaderboard', async () => {
    primeTeam();
    // In the API's order: Open, then Live.
    listContestsMock.mockResolvedValue(apiSuccess({ contests: [open, live] }));
    listMyContestEntriesMock.mockResolvedValue(apiSuccess(myContestEntriesData([
        buildContestEntry({ id: 'entry-open', contestId: 'contest-open', name: 'Sharks 1' }),
        buildContestEntry({ id: 'entry-live', contestId: 'contest-live', name: 'Sharks 1' }),
      ], [{ entryId: 'entry-live', position: 3, displayPosition: '3' }])));

    renderTeamRoutes();

    const section = within(await screen.findByTestId('my-team-your-entries'));
    expect(await section.findByText('Sharks 1 · CFP Championship Stars')).toBeInTheDocument();
    expect(screen.getByTestId('my-team-entry-entry-open-status')).toHaveTextContent(/^Submitted · closes .*Nov 23, 2099/);
    expect(section.getByRole('link', { name: 'Edit picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-open/entries/entry-open');
    expect(screen.getByTestId('my-team-entry-entry-live-status')).toHaveTextContent('Live · 3rd of 14');
    expect(screen.getByTestId('my-team-entry-entry-live')).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-live');
    // The open contest leads, as on Home.
    expect(section.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('CFP Championship Stars'),
      expect.stringContaining('Week 12 Pick'),
    ]);
    expect(getContestLeaderboardMock).not.toHaveBeenCalled();
  });

  it('offers Make week 2 picks on a live weekly contest\'s entry while week 2 takes picks, beside its place', async () => {
    primeTeam();
    const survivor = { ...live, contestType: ContestType.SURVIVOR, coveredSlots: live.coveredSlots.map((slot) => ({ ...slot, weekNumber: 2 })), openPickSlotId: 'contest-slot-event-1' };
    listContestsMock.mockResolvedValue(apiSuccess({ contests: [survivor] }));
    listMyContestEntriesMock.mockResolvedValue(apiSuccess(myContestEntriesData([buildContestEntry({ id: 'entry-live', contestId: 'contest-live', name: 'Sharks 1', slots: [{ contestSeasonSlotId: 'contest-slot-event-1', status: 'DRAFT', canEdit: false }] })], [{ entryId: 'entry-live', position: 3, displayPosition: '3' }])));

    renderTeamRoutes();

    const section = within(await screen.findByTestId('my-team-your-entries'));
    expect(await section.findByRole('link', { name: 'Make week 2 picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-live/entries/entry-live');
    expect(screen.getByTestId('my-team-entry-entry-live-status')).toHaveTextContent('Live · 3rd of 14');
  });

  it('offers week 2 picks only to the survivor entry still in, never to the entry already out', async () => {
    primeTeam();
    const survivor = { ...live, contestType: ContestType.SURVIVOR, coveredSlots: live.coveredSlots.map((slot) => ({ ...slot, weekNumber: 2 })), openPickSlotId: 'contest-slot-event-1' };
    listContestsMock.mockResolvedValue(apiSuccess({ contests: [survivor] }));
    const draft = [{ contestSeasonSlotId: 'contest-slot-event-1', status: 'DRAFT' as const, canEdit: false }];
    listMyContestEntriesMock.mockResolvedValue(apiSuccess(myContestEntriesData([
        buildContestEntry({ id: 'entry-in', contestId: 'contest-live', name: 'Sharks 1', slots: draft }),
        buildContestEntry({ id: 'entry-out', contestId: 'contest-live', name: 'Sharks 2', slots: draft }),
      ], [
        { entryId: 'entry-in', position: 1, tied: false, displayPosition: '1', isOut: false },
        { entryId: 'entry-out', position: 9, tied: false, displayPosition: '9', isOut: true },
      ])));

    renderTeamRoutes();

    const inRow = within(await screen.findByTestId('my-team-entry-entry-in'));
    expect(await inRow.findByRole('link', { name: 'Make week 2 picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-live/entries/entry-in');
    expect(screen.queryByTestId('my-team-entry-entry-out-week-picks')).not.toBeInTheDocument();
  });

  it('asks a draft entry on an open contest to finish its picks, and says only Live for a live entry with no place yet', async () => {
    primeTeam();
    // In the API's order: Open, then Live.
    listContestsMock.mockResolvedValue(apiSuccess({ contests: [open, live] }));
    listMyContestEntriesMock.mockResolvedValue(apiSuccess(myContestEntriesData([
        buildContestEntry({ id: 'entry-open', contestId: 'contest-open', name: 'Sharks 1', slots: [{ contestSeasonSlotId: 'contest-slot-event-1', status: 'DRAFT', canEdit: false }] }),
        buildContestEntry({ id: 'entry-live', contestId: 'contest-live', name: 'Sharks 2' }),
      ])));

    renderTeamRoutes();

    const section = within(await screen.findByTestId('my-team-your-entries'));
    expect(await section.findByRole('link', { name: 'Finish your picks' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-open/entries/entry-open');
    expect(screen.getByTestId('my-team-entry-entry-open-status')).toHaveTextContent(/^Not submitted · closes /);
    expect(screen.getByTestId('my-team-entry-entry-live-status')).toHaveTextContent(/^Live$/);
  });

  it('says the entries could not load, with a retry, when the team\'s entries fail', async () => {
    primeTeam();
    // In the API's order: Open, then Live.
    listContestsMock.mockResolvedValue(apiSuccess({ contests: [open, live] }));
    listMyContestEntriesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Down' } } });

    renderTeamRoutes();

    expect(await screen.findByTestId('my-team-your-entries-error')).toHaveTextContent('We couldn\'t load your entries.');
  });

  it('says so in one line when the team has no entry in a current contest', async () => {
    primeTeam();

    renderTeamRoutes();

    expect(await screen.findByTestId('my-team-your-entries-none')).toHaveTextContent('You have no entries in a current contest.');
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
    listContestFinishedYearsMock.mockResolvedValueOnce({ error: { error: { code: 'INTERNAL_ERROR', message: 'Down' } } });
    listContestFinishedYearsMock.mockResolvedValue(apiSuccess({ years: [] }));

    renderTeamRoutes();

    const error = await screen.findByTestId('my-team-past-contests-error');
    expect(error).toHaveTextContent("We couldn't load your past contests.");
    fireEvent.click(within(error).getByRole('button'));

    expect(await screen.findByTestId('my-team-past-contests-none')).toBeInTheDocument();
  });

  it('says the latest contests could not load, with a retry', async () => {
    primeTeam();
    listContestFinishedYearsMock.mockResolvedValue(apiSuccess({ years: [2026] }));
    getSquadLatestContestsMock.mockResolvedValueOnce({ error: { error: { code: 'INTERNAL_ERROR', message: 'Down' } } });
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
    listSquadEnteredContestsMock.mockResolvedValueOnce({ error: { error: { code: 'INTERNAL_ERROR', message: 'Down' } } });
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

    expect(await screen.findByTestId('my-team-past-contests-none')).toHaveTextContent('No finished contests yet.');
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

describe('My team › This year', () => {
  const YEAR = buildChampionshipCalendar().currentYear;

  it('shows the squad\'s championship place of N, its gap and movement, its own medal counts and matrix row, the cups the API sends and its counted contests', async () => {
    primeTeam();
    getSquadYearMock.mockResolvedValue(apiSuccess({
      squadYear: buildSquadYear({
        cups: [
          buildSquadCup(),
          buildSquadCup({ cupId: 'cup-2', sportLeagueId: 'nfl', name: '2026 NFL Cup', status: 'CROWNED', contestsCounted: 1 }, { trophy: 'CHAMPION' }),
        ],
      }),
    }));
    listSquadCountedContestsMock.mockResolvedValue(apiSuccess({
      contests: [buildContestResult({ squadFinish: { place: 2, tied: false, displayPlace: '2', points: 800 } })],
    }));

    renderTeamRoutes();

    const standing = await screen.findByTestId('squad-year-championship-standing');
    expect(screen.getByText(`${YEAR} so far`)).toBeInTheDocument();
    expect(standing).toHaveTextContent('2nd of 3 · 180 points · 6 behind 1st');
    expect(screen.getByTestId('squad-year-championship')).toHaveAttribute('href', `/league/BIGDAWGS/championships/${YEAR}`);
    expect(screen.getByTestId('squad-year-championship')).toHaveTextContent('▲1');
    expect(screen.getByTestId('squad-year-tile-firsts')).toHaveTextContent('1');
    expect(screen.getByTestId('squad-year-tile-played')).toHaveTextContent('2');
    expect(screen.getByTestId('championship-standing-team-1')).toBeInTheDocument();
    expect(screen.queryByTestId('championship-standings-search')).not.toBeInTheDocument();
    // The API sends only the cups on show; the strip lists those the squad has points in, by cup id.
    expect(screen.getByTestId('squad-year-cup-cup-1')).toHaveTextContent('1st of 3 · 160 points');
    expect(screen.getByTestId('squad-year-cup-cup-1')).toHaveAttribute('href', `/league/BIGDAWGS/championships/${YEAR}/race/cups/cup-1/squads/team-1`);
    expect(screen.getByTestId('squad-year-cup-cup-2')).toHaveTextContent('Champion');
    expect(await screen.findByTestId('squad-year-contest-contest-1')).toHaveTextContent('2 · 80 pts');
    expect(screen.getByTestId('squad-year-contests-heading')).toHaveTextContent(`Contests Casey Crushers played in ${YEAR}`);
    expect(listSquadCountedContestsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-1' }, query: { year: YEAR } }));
  });

  it('narrows its contests to one place when a count in its matrix row is tapped, and shows them all again', async () => {
    primeTeam();
    getSquadYearMock.mockResolvedValue(apiSuccess({ squadYear: buildSquadYear() }));

    renderTeamRoutes();
    // Every read has landed, so the grid is not re-rendered under the click.
    await screen.findByTestId('squad-history-trophies-none');

    fireEvent.click(await screen.findByTestId('championship-cell-team-1-2'));

    await waitFor(() => expect(screen.getByTestId('squad-year-contests-heading')).toHaveTextContent(`Contests Casey Crushers finished 2nd in ${YEAR}`));
    await waitFor(() => expect(listSquadCountedContestsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-1' }, query: { year: YEAR, place: 2 } })));
    fireEvent.click(screen.getByTestId('squad-year-contests-clear'));
    await waitFor(() => expect(screen.getByTestId('squad-year-contests-heading')).toHaveTextContent(`Contests Casey Crushers played in ${YEAR}`));
  });

  it('says when nothing has counted yet, and leaves the championship card off for a squad with no row', async () => {
    primeTeam();
    getSquadYearMock.mockResolvedValue(apiSuccess({ squadYear: buildSquadYear({ championship: buildSquadChampionship({ contestsCounted: 0, pointsBehindLeader: 0 }, { played: 0 }), cups: [] }) }));

    renderTeamRoutes();

    expect(await screen.findByTestId('squad-year-championship-standing')).toHaveTextContent('No championship contest has counted yet');
    expect(await screen.findByTestId('squad-year-contests-empty')).toHaveTextContent(`Casey Crushers hasn't placed in a counted contest in ${YEAR} yet.`);
  });

  it('says the squad\'s year could not load rather than showing an empty one', async () => {
    primeTeam();
    getSquadYearMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Down' } } });

    renderTeamRoutes();

    expect(await screen.findByTestId('squad-year-error')).toBeInTheDocument();
    expect(screen.queryByTestId('squad-year-championship')).not.toBeInTheDocument();
  });

  it('shows another team\'s year on its page, read for that team', async () => {
    primeTeam();
    getSquadYearMock.mockResolvedValue(apiSuccess({ squadYear: buildSquadYear({ squadId: 'team-2', championship: buildSquadChampionship({ pointsBehindLeader: 0 }, { squadId: 'team-2', squadName: 'Rival Squad', position: 1, displayPosition: '1' }) }) }));

    renderTeamRoutes('/league/BIGDAWGS/teams/team-2');

    expect(await screen.findByTestId('squad-year-championship-standing')).toHaveTextContent('1st of 3 · 180 points · Leads');
    expect(getSquadYearMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-2' }, query: { year: YEAR } }));
  });
});

describe('My team › Contests run every Season', () => {
  it('shows the first recurring contest Season by Season, newest first, with the team\'s place of the entries ranked, a tie, a did-not-play Season, and each place linking to its contest', async () => {
    primeTeam();
    getSquadRecurringContestsMock.mockResolvedValue(apiSuccess({ sportLeagues: buildRecurringSportLeagues() }));

    renderTeamRoutes();

    const card = await screen.findByTestId('recurring-history');
    expect(within(card).getByText('Contests run every Season')).toBeInTheDocument();
    expect(screen.getByTestId('recurring-history-picker')).toHaveDisplayValue('Masters Tiered: 1 golfer per tier');
    const rows = within(screen.getByTestId('recurring-history-seasons'));
    expect(rows.getByTestId('recurring-history-contest-contest-masters-26')).toHaveTextContent('2026');
    expect(rows.getByTestId('recurring-history-contest-contest-masters-26')).toHaveTextContent('T1');
    expect(rows.getByTestId('recurring-history-contest-contest-masters-26')).toHaveTextContent('of 12 entries');
    expect(rows.getByTestId('recurring-history-contest-contest-masters-26')).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-masters-26');
    expect(rows.getByTestId('recurring-history-contest-contest-masters-25')).toHaveTextContent('3rd');
    expect(rows.getByTestId('recurring-history-contest-contest-masters-25')).toHaveTextContent('of 1 entry');
    expect(rows.getByTestId('recurring-history-season-00000000-0000-4000-8000-000000000403-did-not-play')).toHaveTextContent('2024Did not play');
    expect(getSquadRecurringContestsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-1' } }));
  });

  it('groups the picker by sport league and shows another recurring contest\'s Seasons when it is picked', async () => {
    primeTeam();
    getSquadRecurringContestsMock.mockResolvedValue(apiSuccess({ sportLeagues: buildRecurringSportLeagues() }));

    renderTeamRoutes();

    const picker = await screen.findByTestId('recurring-history-picker');
    expect(within(picker).getAllByRole('group').map((group) => group.getAttribute('label'))).toEqual(['PGA Tour', 'NFL']);
    fireEvent.change(picker, { target: { value: within(picker).getByRole<HTMLOptionElement>('option', { name: 'NFL Playoffs Bracket' }).value } });

    const row = await screen.findByTestId('recurring-history-contest-contest-bracket-26');
    expect(row).toHaveTextContent('2025-26');
    expect(row).toHaveTextContent('2nd');
    expect(screen.queryByTestId('recurring-history-contest-contest-masters-26')).not.toBeInTheDocument();
  });

  it('leaves the card off when the league runs no recurring contest the team could have played', async () => {
    primeTeam();

    renderTeamRoutes();

    await screen.findByTestId('squad-history-trophies-none');
    await waitFor(() => expect(getSquadRecurringContestsMock).toHaveBeenCalled());
    expect(screen.queryByTestId('recurring-history')).not.toBeInTheDocument();
  });

  it('says the recurring contests could not load, with a retry, when the read fails', async () => {
    primeTeam();
    getSquadRecurringContestsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Down' } } });

    renderTeamRoutes();

    expect(await screen.findByTestId('recurring-history-error')).toHaveTextContent("We couldn't load this team's contests run every Season.");
  });
});

describe('My team › Team icon in the heading', () => {
  it("draws the viewer's team icon in its own colour, not the avatar's default yellow", async () => {
    primeTeam();

    renderTeamRoutes();

    const icon = await screen.findByLabelText('Casey Crushers icon');
    expect(icon).toHaveClass(getTeamIconOption(buildLeagueSquad().iconKey).themeClass);
    expect(icon).not.toHaveClass('bg-primary/10');
  });

  it("draws another team's icon in its own colour on that team's page", async () => {
    primeTeam();

    renderTeamRoutes('/league/BIGDAWGS/teams/team-2');

    const icon = await screen.findByLabelText('Rival Squad icon');
    expect(icon).toHaveClass(getTeamIconOption(rivalTeam.iconKey).themeClass);
    expect(icon).not.toHaveClass('bg-primary/10');
  });
});

describe('My team › This year › Yours marker', () => {
  it("marks the viewer's own squad with Yours in its championship row", async () => {
    primeTeam();
    getSquadYearMock.mockResolvedValue(apiSuccess({ squadYear: buildSquadYear() }));

    renderTeamRoutes();

    expect(await screen.findByTestId('squad-year-championship-standing')).toBeInTheDocument();
    expect(screen.getByText('Yours')).toBeInTheDocument();
  });

  it("leaves Yours off another team's championship row on that team's page", async () => {
    primeTeam();
    getSquadYearMock.mockResolvedValue(apiSuccess({ squadYear: buildSquadYear({ squadId: 'team-2', championship: buildSquadChampionship({ pointsBehindLeader: 0 }, { squadId: 'team-2', squadName: 'Rival Squad', position: 1, displayPosition: '1' }) }) }));

    renderTeamRoutes('/league/BIGDAWGS/teams/team-2');

    expect(await screen.findByTestId('squad-year-championship-standing')).toBeInTheDocument();
    expect(screen.queryByText('Yours')).not.toBeInTheDocument();
  });
});

describe('My team › Trophies and past years', () => {
  const YEAR = buildChampionshipCalendar().currentYear;

  it('shows the squad\'s contest medals over all contests, with its top tens, and every trophy it won, each opening where it was won', async () => {
    primeTeam();
    getSquadHistoryMock.mockResolvedValue(apiSuccess({ squadHistory: buildSquadHistory() }));

    renderTeamRoutes();

    expect(await screen.findByTestId('squad-history-medal-firsts')).toHaveTextContent('4');
    expect(screen.getByTestId('squad-history-medal-seconds')).toHaveTextContent('2');
    expect(screen.getByTestId('squad-history-medal-thirds')).toHaveTextContent('1');
    expect(screen.getByTestId('squad-history-medal-top-tens')).toHaveTextContent('9');
    expect(screen.getByTestId('squad-history-medals-scope')).toHaveTextContent('All contests');
    const championship = screen.getByTestId('squad-history-trophy-2025-championship');
    expect(championship).toHaveTextContent('2025 Derek\'s Pool Cup · Runner-up');
    expect(championship).toHaveAttribute('href', '/league/BIGDAWGS/championships/2025');
    const cup = screen.getByTestId('squad-history-trophy-2025-cup-nfl');
    expect(cup).toHaveTextContent('2025 NFL Cup · Champion');
    expect(cup).toHaveAttribute('href', '/league/BIGDAWGS/championships/2025/race/cups/cup-nfl');
  });

  it('says the shelf is empty rather than showing nothing when the squad has won no trophy', async () => {
    primeTeam();

    renderTeamRoutes();

    expect(await screen.findByTestId('squad-history-trophies-none')).toHaveTextContent('No trophies yet.');
    expect(screen.queryByTestId('squad-history-years')).not.toBeInTheDocument();
  });

  it('lists each year the squad placed in with its championship place and cup finishes, and opens a year here from the strip or the picker', async () => {
    primeTeam();
    getSquadHistoryMock.mockResolvedValue(apiSuccess({ squadHistory: buildSquadHistory() }));

    renderTeamRoutes();

    const past = await screen.findByTestId('squad-history-year-2025');
    expect(past).toHaveTextContent('2025');
    expect(past).toHaveTextContent('Championship 2nd of 12 · 2025 NFL Cup champion');
    // The running year has nothing placed yet, so the strip leaves it out.
    expect(screen.queryByTestId(`squad-history-year-${YEAR}`)).not.toBeInTheDocument();

    fireEvent.click(past);

    await waitFor(() => expect(getSquadYearMock).toHaveBeenCalledWith(expect.objectContaining({ query: { year: 2025 } })));
    const season = screen.getByRole('combobox', { name: 'Season' });
    expect(season).toBe(screen.getByTestId('squad-history-year'));
    expect(season).toHaveValue('2025');
    fireEvent.change(season, { target: { value: String(YEAR) } });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Season' })).toHaveValue(String(YEAR)));
  });

  it('shows the records the squad holds, with when it set each, and leaves out the ones another squad holds', async () => {
    primeTeam();
    const mine = { squadId: 'team-1', squadName: 'Casey Crushers', squadIconKey: 'CAPTAIN_SMILE_FIELD' } as const;
    const rival = { squadId: 'team-2', squadName: 'Rival Squad', squadIconKey: 'CAPTAIN_SMILE_FIELD' } as const;
    listRecordsMock.mockResolvedValue(apiSuccess({ records: [
      {
        type: 'MOST_WINS_IN_A_YEAR', isHallOfLame: false,
        best: { value: 4, holders: [{ squad: rival, year: 2025, contestId: null, contestName: null }, { squad: mine, year: 2024, contestId: null, contestName: null }] },
        nextBest: null,
      },
      {
        type: 'MOST_WINS_ALL_TIME', isHallOfLame: false,
        best: { value: 9, holders: [{ squad: rival, year: null, contestId: null, contestName: null }] },
        nextBest: { value: 7, holders: [{ squad: mine, year: null, contestId: null, contestName: null }] },
      },
      {
        type: 'BIGGEST_FIELD_WON', isHallOfLame: false,
        best: { value: 48, holders: [{ squad: mine, year: 2025, contestId: 'contest-1', contestName: 'Masters Pick 6' }] },
        nextBest: null,
      },
    ] }));

    renderTeamRoutes();

    expect(await screen.findByTestId('squad-record-MOST_WINS_IN_A_YEAR')).toHaveTextContent('Most wins in a year4 wins · 2024');
    expect(screen.getByTestId('squad-record-BIGGEST_FIELD_WON')).toHaveTextContent('Biggest field won48 entries · Masters Pick 6 (2025)');
    // Next best is not a record held, so the all-time count stays on the record book only.
    expect(screen.queryByTestId('squad-record-MOST_WINS_ALL_TIME')).not.toBeInTheDocument();
  });

  it('puts each perpetual trophy plate the API names for the squad in its trophy case, in the API\'s order', async () => {
    primeTeam();
    const trophy = {
      templateId: '11111111-1111-4111-8111-111111111111',
      slotDefinitionIds: [],
      name: 'Super Bowl Squares',
      sportLeagueName: 'NFL',
      contestType: 'SQUARES' as const,
    };
    const mine = { squadId: 'team-1', squadName: 'Casey Crushers', squadIconKey: 'CAPTAIN_SMILE_FIELD' } as const;
    getSquadHistoryMock.mockResolvedValue(apiSuccess({ squadHistory: buildSquadHistory({ trophies: [], plates: [
      { trophy, plate: { seasonId: 'season-2025', seasonName: '2025', year: 2025, winners: [mine] } },
      { trophy, plate: { seasonId: 'season-2023', seasonName: '2023', year: 2023, winners: [mine] } },
    ] }) }));

    renderTeamRoutes();

    expect(await screen.findByTestId('squad-history-plate-11111111-1111-4111-8111-111111111111-season-2025')).toHaveTextContent('2025 Super Bowl Squares (NFL)');
    expect(screen.getAllByTestId(/^squad-history-plate-/).map((row) => row.getAttribute('data-testid'))).toEqual([
      'squad-history-plate-11111111-1111-4111-8111-111111111111-season-2025',
      'squad-history-plate-11111111-1111-4111-8111-111111111111-season-2023',
    ]);
    // A plate is a trophy, so the empty shelf's note gives way to it.
    expect(screen.queryByTestId('squad-history-trophies-none')).not.toBeInTheDocument();
  });

  it('shows no records section for a squad that holds none', async () => {
    primeTeam();

    renderTeamRoutes();

    expect(await screen.findByTestId('squad-history-trophies-none')).toBeInTheDocument();
    await waitFor(() => expect(listRecordsMock).toHaveBeenCalled());
    expect(screen.queryByTestId('squad-records')).not.toBeInTheDocument();
  });

  it('says the trophies could not load, and still shows the year', async () => {
    primeTeam();
    getSquadYearMock.mockResolvedValue(apiSuccess({ squadYear: buildSquadYear() }));
    getSquadHistoryMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Down' } } });

    renderTeamRoutes();

    expect(await screen.findByTestId('squad-history-error')).toBeInTheDocument();
    expect(await screen.findByTestId('squad-year-championship-standing')).toBeInTheDocument();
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
    fireEvent.click(screen.getByTestId(`team-icon-${TeamIconKey.CAPTAIN_WINK_OCEAN}`));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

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
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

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
      error: { error: { code: 'SQUAD_NAME_TAKEN', message: 'Team name is already taken.' } },
    });

    renderTeamRoutes();

    fireEvent.change(await screen.findByTestId('create-team-name'), { target: { value: 'Derek Squad' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Someone in this league already uses that name.')).toBeInTheDocument();
    expect(screen.getByTestId('create-team-name')).toHaveValue('Derek Squad');
  });

  it('says why the member cannot choose a name while the league is inactive', async () => {
    primeTeam({ league: { status: LeagueStatus.INACTIVE }, squadId: null, squads: [] });

    renderTeamRoutes();

    expect(await screen.findByTestId('my-team-league-inactive')).toHaveTextContent('you can\'t create a team in it');
    expect(screen.getByTestId('create-team-save')).toBeDisabled();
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

  it('shows the reason and keeps the email when a co-owner invite is rejected', async () => {
    primeTeam();
    createSquadOwnerInvitationMock.mockResolvedValue({
      error: { error: { code: 'SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT', message: 'That person already belongs to this league.' } },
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
  });

  it('shows a failed replacement\'s reason and keeps the Replace owner form open with the email', async () => {
    primeTeam({ squads: [buildLeagueSquad({ members: [buildLeagueSquadMember(), coOwner], memberCount: 2 })] });
    replaceSquadOwnerMock.mockResolvedValue({
      error: { error: { code: 'SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT', message: 'That person is already in this league.' } },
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

  it('shows the reason when revoking a pending owner invite fails', async () => {
    primeTeam();
    listSquadOwnerInvitationsMock.mockResolvedValue(apiSuccess({ invitations: [pendingOwnerInvite] }));
    revokeSquadOwnerInvitationMock.mockResolvedValue({
      error: { error: { code: 'SQUAD_OWNER_INVITATION_NOT_PENDING', message: 'That invite was already accepted.' } },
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
    fireEvent.click(screen.getByTestId(`team-icon-${TeamIconKey.HELMET_BOLT_MIDNIGHT}`));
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
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: getLeagueByCodeQueryKey({ path: { leagueCode: 'BIGDAWGS' } }) }),
    ));
  });

  it('shows the reason and keeps the typed name and chosen icon when saving is rejected', async () => {
    primeTeam();
    updateLeagueSquadMock.mockResolvedValue({
      error: { error: { code: 'SQUAD_NAME_TAKEN', message: 'Another team in this league already uses that name.' } },
    });

    renderTeamRoutes('/league/BIGDAWGS/team/edit');

    fireEvent.change(await screen.findByTestId('edit-team-name'), { target: { value: 'Rival Squad' } });
    fireEvent.click(screen.getByTestId(`team-icon-${TeamIconKey.HELMET_BOLT_MIDNIGHT}`));
    fireEvent.click(screen.getByTestId('edit-team-save'));

    expect(await screen.findByText('Someone in this league already uses that name.')).toBeInTheDocument();
    expect(screen.getByTestId('edit-team-name')).toHaveValue('Rival Squad');
    expect(screen.getByTestId(`team-icon-${TeamIconKey.HELMET_BOLT_MIDNIGHT}`)).toHaveAttribute('aria-pressed', 'true');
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

  it('opens the edit form while the league is inactive and shows the API\'s refusal on save, keeping the typed name', async () => {
    primeTeam({ league: { status: LeagueStatus.INACTIVE } });
    updateLeagueSquadMock.mockResolvedValue({
      error: { error: { code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE', message: 'Inactive leagues are read-only outside lifecycle actions' } },
    });

    renderTeamRoutes('/league/BIGDAWGS/team/edit');

    fireEvent.change(await screen.findByTestId('edit-team-name'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByTestId('edit-team-save'));

    expect(await screen.findByText('This league is inactive, so it takes no changes until a commissioner activates it again.')).toBeInTheDocument();
    expect(screen.getByTestId('edit-team-name')).toHaveValue('Renamed');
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

    expect(await screen.findByTestId('team-page-identity')).toHaveTextContent('Rival Squad');
    const owners = within(screen.getByTestId('team-page-owners'));
    // A member never sees another member's account, so an owner's name is not a link.
    expect(owners.getByText('Riley Rival')).toBeInTheDocument();
    expect(owners.queryByRole('link', { name: /Riley Rival/ })).not.toBeInTheDocument();
    expect(await owners.findByText('Commissioner')).toBeInTheDocument();
    expect(screen.queryByTestId('team-page-manage')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(listLeagueMembersMock).not.toHaveBeenCalled();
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

  it('reads only the team it shows, not every team in the league', async () => {
    primeTeam();

    renderTeamRoutes('/league/BIGDAWGS/teams/team-2');

    await screen.findByTestId('team-page-identity');
    expect(getLeagueSquadMock).toHaveBeenCalledTimes(1);
    expect(getLeagueSquadMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-2' } }));
  });

  it('says the member could not be loaded, not that they left, under a placeholder header, when reading the team fails', async () => {
    primeTeam();
    getLeagueSquadMock.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', message: 'Teams are unavailable right now.' } },
      status: 500,
    });

    renderTeamRoutes('/league/BIGDAWGS/teams/team-2');

    expect(await screen.findByTestId('team-page-error')).toHaveTextContent("We couldn't load this member.");
    expect(screen.getByTestId('team-page-pending-header')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByTestId('team-page-not-found')).not.toBeInTheDocument();
  });
});

describe('My team › on a plan without trophies or past years', () => {
  const YEAR = buildChampionshipCalendar().currentYear;
  const without = (...locked: PlanFeature[]) => ({
    planEntitlements: buildPlanEntitlements({ features: Object.values(PlanFeature).filter((feature) => !locked.includes(feature)) }),
  });

  it('shows the trophy shelf\'s name and a short note instead of the shelf, and still shows the squad\'s year', async () => {
    primeTeam({ league: without(PlanFeature.TROPHY_SHELF) });

    renderTeamRoutes();

    expect(await screen.findByTestId('plan-locked-TROPHY_SHELF')).toHaveTextContent('Trophy shelf');
    expect(await screen.findByTestId('squad-year')).toBeInTheDocument();
    expect(getSquadHistoryMock).not.toHaveBeenCalled();
    expect(listPerpetualTrophiesMock).not.toHaveBeenCalled();
  });

  it('lists every year without past years, and picking a closed one shows the plan notice in its place, reading nothing of it, with no All years strip', async () => {
    primeTeam({ league: without(PlanFeature.PAST_YEARS) });
    getSquadHistoryMock.mockResolvedValue(apiSuccess({ squadHistory: buildSquadHistory() }));

    renderTeamRoutes();

    expect(await screen.findByTestId('squad-year')).toBeInTheDocument();
    const picker = screen.getByTestId('squad-history-year');
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual([`${YEAR} · Open`, '2025', '2024']);
    expect(await screen.findByTestId('squad-history-medal-firsts')).toBeInTheDocument();
    expect(screen.queryByTestId('squad-history-years')).not.toBeInTheDocument();

    fireEvent.change(picker, { target: { value: '2025' } });

    expect(await screen.findByTestId('plan-locked-PAST_YEARS')).toHaveTextContent('Past years');
    expect(screen.getByTestId('squad-history-year')).toHaveValue('2025');
    expect(screen.queryByTestId('squad-year')).not.toBeInTheDocument();
    expect(getSquadYearMock).toHaveBeenCalled();
    expect(getSquadYearMock).not.toHaveBeenCalledWith(expect.objectContaining({ query: { year: 2025 } }));
  });

  it('asks for no records without the record book', async () => {
    primeTeam({ league: without(PlanFeature.RECORD_BOOK) });

    renderTeamRoutes();

    expect(await screen.findByTestId('squad-history-trophies-none')).toBeInTheDocument();
    expect(listRecordsMock).not.toHaveBeenCalled();
  });
});
