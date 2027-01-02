import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SquadStatus, TeamIconKey, LeagueStatus } from '@poolmaster/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, Outlet } from 'react-router';
import { DataMemoryRouter } from '@/test/data-memory-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { listLeagueMembersQueryKey, listLeaguesQueryKey } from '@/lib/api';
import { AuthProvider } from '@/features/auth/auth-provider';
import { ShellNavigation } from '@/features/app-shell/navigation/shell-navigation';
import { LeagueSettingsPage } from '@/features/leagues/league-settings-page';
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
  listLeagueSquadsData,
  updateLeagueSquadData,
} from '@/features/leagues/test/fixtures';
import { CommissionerRouteGuard, MemberRouteGuard } from '@/routes/route-guards';
import { AdminEditTeamPage } from './admin-edit-team-page';
import { InvitesPage } from './invites-page';
import { ManageTeamPage } from './manage-team-page';
import { ManageTeamsPage } from './manage-teams-page';
import { leagueContextReadsOfEveryLeague } from '@/features/leagues/league-cache';

const deleteLeagueSquadMock = vi.fn();
const getCurrentUserMock = vi.fn();
const getLeagueByCodeMock = vi.fn();
const getLeagueSquadMock = vi.fn();
const inactivateLeagueSquadMock = vi.fn();
const listLeagueInvitationsMock = vi.fn();
const listLeagueMembersMock = vi.fn();
const listLeagueSquadsMock = vi.fn();
const listSquadOwnerInvitationsMock = vi.fn();
const refreshTokenMock = vi.fn();
const updateLeagueSquadMock = vi.fn();

bindApiMocks({
  deleteLeagueSquad: deleteLeagueSquadMock,
  getUser: getCurrentUserMock,
  getLeagueByCode: getLeagueByCodeMock,
  getLeagueSquad: getLeagueSquadMock,
  inactivateLeagueSquad: inactivateLeagueSquadMock,
  listLeagueInvitations: listLeagueInvitationsMock,
  listLeagueMembers: listLeagueMembersMock,
  listLeagueSquads: listLeagueSquadsMock,
  listSquadOwnerInvitations: listSquadOwnerInvitationsMock,
  refreshToken: refreshTokenMock,
  updateLeagueSquad: updateLeagueSquadMock,
});

function renderAdmin(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <DataMemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<MemberRouteGuard />}>
              <Route element={<CommissionerRouteGuard />} path="/league/:leagueCode/admin">
                <Route element={<><ShellNavigation /><Outlet /></>}>
                  <Route element={<LeagueSettingsPage />} index />
                  <Route element={<ManageTeamsPage />} path="teams" />
                  <Route element={<ManageTeamPage />} path="teams/:teamId" />
                  <Route element={<AdminEditTeamPage />} path="teams/:teamId/edit" />
                  <Route element={<InvitesPage />} path="invites" />
                </Route>
              </Route>
            </Route>
            <Route element={<div data-testid="league-home-destination" />} path="/league/:leagueCode" />
          </Routes>
        </DataMemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}

const commissionerTeam = buildLeagueSquad({ members: [buildLeagueSquadMember({ leagueRole: 'COMMISSIONER' })] });
const memberTeam = buildLeagueSquad({
  id: 'team-2',
  name: 'Second Team',
  members: [buildLeagueSquadMember({
    id: 'team-membership-2',
    squadId: 'team-2',
    userId: 'user-2',
    user: buildMemberUser({ id: 'user-2', name: 'Morgan Member' }),
  })],
});
const inactiveTeam = buildLeagueSquad({ id: 'team-3', name: 'Retired Rockets', status: SquadStatus.INACTIVE, members: [] });

function primeMocks({
  isRootAdmin = false,
  leagueRole = 'COMMISSIONER',
  isLeagueActive = true,
}: { isRootAdmin?: boolean; leagueRole?: 'COMMISSIONER' | 'MEMBER'; isLeagueActive?: boolean } = {}) {
  getCurrentUserMock.mockResolvedValue(apiSuccess({ user: buildCurrentUser({ isRootAdmin }) }));
  refreshTokenMock.mockResolvedValue({ data: null });
  getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(
    buildLeague({ status: isLeagueActive ? LeagueStatus.ACTIVE : LeagueStatus.INACTIVE }),
    { membership: buildLeagueMembership({ role: leagueRole }) },
  )));
  listLeagueMembersMock.mockResolvedValue(apiSuccess({
    members: [
      buildLeagueMembership({ id: 'm-1', userId: 'user-1', role: 'COMMISSIONER' }),
      buildLeagueMembership({ id: 'm-2', userId: 'user-2', role: 'MEMBER' }),
    ],
  }));
  listLeagueSquadsMock.mockResolvedValue(apiSuccess(listLeagueSquadsData([commissionerTeam, memberTeam, inactiveTeam])));
  getLeagueSquadMock.mockImplementation(getLeagueSquadFrom([commissionerTeam, memberTeam, inactiveTeam]));
  listSquadOwnerInvitationsMock.mockResolvedValue(apiSuccess({ invitations: [] }));
  listLeagueInvitationsMock.mockResolvedValue(apiSuccess({ invitations: [] }));
}

afterEach(() => {
  for (const mock of [
    deleteLeagueSquadMock, getCurrentUserMock, getLeagueByCodeMock, getLeagueSquadMock, inactivateLeagueSquadMock,
    listLeagueInvitationsMock, listLeagueMembersMock, listLeagueSquadsMock, listSquadOwnerInvitationsMock,
    refreshTokenMock, updateLeagueSquadMock,
  ]) {
    mock.mockReset();
  }
});

describe('Commissioner tools › Teams', () => {
  it('sends a member who opens the team admin list to League Home', async () => {
    primeMocks({ leagueRole: 'MEMBER' });

    renderAdmin('/league/BIGDAWGS/admin/teams');

    expect(await screen.findByTestId('league-home-destination')).toBeInTheDocument();
  });

  it('lists every member\'s squad with its row linked to its Manage page, marks the commissioner\'s from the owners\' league roles on the team list without reading the roster, and highlights Members in the menu', async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin/teams');

    const first = within(await screen.findByTestId('admin-teams-row-team-1'));
    const teamLinks = first.getAllByRole('link');
    expect(teamLinks).toHaveLength(1);
    expect(teamLinks[0]).toHaveAttribute('href', '/league/BIGDAWGS/admin/teams/team-1');
    expect(first.queryByRole('link', { name: 'Manage' })).not.toBeInTheDocument();
    // The line is drawn under the owners, and again under the name for a phone.
    expect(first.getAllByText('Commissioner').length).toBeGreaterThan(0);
    expect(within(screen.getByTestId('admin-teams-row-team-2')).queryByText('Commissioner')).not.toBeInTheDocument();
    expect(screen.getByTestId('commissioner-tools-menu-teams')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('commissioner-tools-menu-teams')).toHaveTextContent('Members');
    expect(screen.getByTestId('admin-teams-invite')).toHaveAttribute('href', '/league/BIGDAWGS/admin/invites');
    expect(listLeagueMembersMock).not.toHaveBeenCalled();
  });

  it('opens a team\'s Manage page from a click anywhere on its row', async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin/teams');
    const row = await screen.findByTestId('admin-teams-row-team-1');
    await userEvent.click(within(row).getByTestId('admin-teams-table-status-team-1'));

    expect(await screen.findByTestId('manage-team-page')).toBeInTheDocument();
  });

  it('offers the team\'s own page from its row\'s "⋯"', async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin/teams');
    const row = within(await screen.findByTestId('admin-teams-row-team-1'));
    await userEvent.click(row.getByRole('button', { name: /^Actions for / }));

    expect(screen.getByRole('menuitem', { name: 'View team page' })).toHaveAttribute('href', '/league/BIGDAWGS/teams/team-1');
  });

  it('inactivates a team from its row\'s "⋯" only after the commissioner confirms, and reads the list again', async () => {
    primeMocks();
    inactivateLeagueSquadMock.mockResolvedValue(apiSuccess({ squad: { ...memberTeam, status: SquadStatus.INACTIVE } }));

    const { queryClient } = renderAdmin('/league/BIGDAWGS/admin/teams');
    const row = within(await screen.findByTestId('admin-teams-row-team-2'));
    await userEvent.click(row.getByRole('button', { name: 'Actions for Second Team' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Inactivate' }));

    expect(await screen.findByRole('dialog')).toHaveTextContent('Inactivate Second Team');
    expect(inactivateLeagueSquadMock).not.toHaveBeenCalled();
    const readsBefore = listLeagueSquadsMock.mock.calls.length;
    const memberList = listLeagueMembersQueryKey({ path: { id: memberTeam.leagueId } });
    queryClient.setQueryData(memberList, { members: [] });
    queryClient.setQueryData(listLeaguesQueryKey(), { leagues: [] });
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Inactivate' }));

    await waitFor(() => expect(inactivateLeagueSquadMock).toHaveBeenCalledTimes(1));
    expect(inactivateLeagueSquadMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: memberTeam.leagueId, squadId: 'team-2' } }));
    await waitFor(() => expect(listLeagueSquadsMock.mock.calls.length).toBeGreaterThan(readsBefore));
    await waitFor(() => expect(queryClient.getQueryState(memberList)?.isInvalidated).toBe(true));
    expect(queryClient.getQueryState(listLeaguesQueryKey())?.isInvalidated).toBe(true);
  });

  it.each([
    { why: 'the team is already inactive', isLeagueActive: true, teamId: 'team-3', name: 'Retired Rockets' },
    { why: 'the league is inactive', isLeagueActive: false, teamId: 'team-2', name: 'Second Team' },
  ])('keeps Inactivate on the row but off, with the reason, when $why', async ({ isLeagueActive, teamId, name }) => {
    primeMocks({ isLeagueActive });

    renderAdmin('/league/BIGDAWGS/admin/teams');
    const row = within(await screen.findByTestId(`admin-teams-row-${teamId}`));
    await userEvent.click(row.getByRole('button', { name: `Actions for ${name}` }));

    const item = screen.getByRole('menuitem', { name: /Inactivate/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(item);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('narrows the list to teams with a commissioner, or to inactive teams, each choice counting its teams', async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin/teams');
    await screen.findByTestId('admin-teams-row-team-1');

    expect(screen.getByRole('radio', { name: 'All, 3 teams' })).toBeChecked();
    expect(screen.getByTestId('admin-teams-table-row-count')).toHaveTextContent(/^3 teams$/);
    fireEvent.click(screen.getByRole('radio', { name: 'With a commissioner, 1 team' }));
    expect(screen.getByTestId('admin-teams-table-row-count')).toHaveTextContent(/^1 team$/);
    expect(screen.getByTestId('admin-teams-row-team-1')).toBeInTheDocument();
    expect(screen.queryByTestId('admin-teams-row-team-2')).not.toBeInTheDocument();
    expect(screen.queryByTestId('admin-teams-row-team-3')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: 'Inactive, 1 team' }));
    expect(screen.getByTestId('admin-teams-row-team-3')).toBeInTheDocument();
    expect(screen.queryByTestId('admin-teams-row-team-1')).not.toBeInTheDocument();
  });

  it('opens on the inactive teams when a link names them', async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin/teams?show=inactive');

    expect(await screen.findByTestId('admin-teams-row-team-3')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Inactive, 1 team' })).toBeChecked();
    expect(screen.queryByTestId('admin-teams-row-team-1')).not.toBeInTheDocument();
  });

  it('says the members could not be loaded and reads them again on Try again', async () => {
    primeMocks();
    listLeagueSquadsMock.mockReset().mockResolvedValueOnce({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'down' } }, status: 500 });

    renderAdmin('/league/BIGDAWGS/admin/teams');
    expect(await screen.findByTestId('admin-teams-error')).toHaveTextContent("We couldn't load this league's members.");
    listLeagueSquadsMock.mockResolvedValue(apiSuccess(listLeagueSquadsData([memberTeam])));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByTestId('admin-teams-row-team-2')).toBeInTheDocument();
  });

  it('says no one has joined yet when the league has no teams', async () => {
    primeMocks();
    listLeagueSquadsMock.mockResolvedValue(apiSuccess(listLeagueSquadsData([])));

    renderAdmin('/league/BIGDAWGS/admin/teams');

    expect(await screen.findByText('No one has joined this league yet.')).toBeInTheDocument();
  });

  it('says no members match when a search finds no team, rather than that the league is empty', async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin/teams');
    fireEvent.change(await screen.findByTestId('admin-teams-search'), { target: { value: 'Nobody By This Name' } });

    expect(await screen.findByText('No teams match.')).toBeInTheDocument();
  });

  it('finds a team by its owner\'s name', async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin/teams');

    fireEvent.change(await screen.findByTestId('admin-teams-search'), { target: { value: 'Morgan' } });

    expect(await screen.findByTestId('admin-teams-row-team-2')).toBeInTheDocument();
    expect(screen.queryByTestId('admin-teams-row-team-1')).not.toBeInTheDocument();
  });

  it('links the Commissioners row of League settings to the team admin list', async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin');

    const commissioners = within(await screen.findByTestId('league-settings-commissioners'));
    expect(commissioners.getByRole('link', { name: 'Change' })).toHaveAttribute('href', '/league/BIGDAWGS/admin/teams');
  });
});

describe('Commissioner tools › Manage team', () => {
  it('shows the team\'s settings, an Edit link and its owners', async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin/teams/team-2');

    expect(await screen.findByTestId('manage-team-identity')).toHaveTextContent('Second Team');
    expect(screen.getByTestId('manage-team-identity-meta')).toHaveTextContent('1 ownerActive');
    expect(screen.getByTestId('manage-team-edit')).toHaveAttribute('href', '/league/BIGDAWGS/admin/teams/team-2/edit');
    expect(screen.getByTestId('manage-team-edit')).toHaveAttribute('aria-disabled', 'false');
    expect(within(screen.getByTestId('manage-team-owners')).getByText('Morgan Member')).toBeInTheDocument();
    // A team's page sits under Members, and its way back to the list is first in the second row.
    expect(screen.getByTestId('commissioner-tools-menu-teams')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('navigation-way-back')).toHaveAttribute('href', '/league/BIGDAWGS/admin/teams');
  });

  it("draws the managed team's icon in its own colour, not the avatar's default yellow", async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin/teams/team-2');

    const icon = await screen.findByLabelText('Second Team icon');
    expect(icon).not.toHaveClass('bg-primary/10');
    expect(icon.className).toMatch(/team-icon-theme-/);
  });

  it('labels each owner with their league role from the team read, without reading the league roster', async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin/teams/team-1');

    const owner = within(await screen.findByTestId('my-team-member-user-1'));
    expect(owner.getByText('Commissioner')).toBeInTheDocument();
    renderAdmin('/league/BIGDAWGS/admin/teams/team-2');
    const member = within(await screen.findByTestId('my-team-member-user-2'));
    expect(member.getByText('Member')).toBeInTheDocument();
    expect(listLeagueMembersMock).not.toHaveBeenCalled();
  });

  it('reads only the team it manages, not every team in the league', async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin/teams/team-2');

    await screen.findByTestId('manage-team-identity');
    expect(getLeagueSquadMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-2' } }));
    expect(listLeagueSquadsMock).not.toHaveBeenCalled();
  });

  it('warns that pending owner invitations could not be loaded rather than showing none', async () => {
    primeMocks();
    listSquadOwnerInvitationsMock.mockRejectedValue(new Error('Invitations unavailable'));

    renderAdmin('/league/BIGDAWGS/admin/teams/team-2');

    expect(await screen.findByTestId('manage-team-owners-invitations-error'))
      .toHaveTextContent('Owner invitations are temporarily unavailable');
    expect(within(screen.getByTestId('manage-team-owners')).getByText('Morgan Member')).toBeInTheDocument();
  });

  it('inactivates the squad, named on its button, only after the commissioner confirms', async () => {
    primeMocks();
    inactivateLeagueSquadMock.mockResolvedValue(apiSuccess(updateLeagueSquadData({ ...memberTeam, status: SquadStatus.INACTIVE })));

    renderAdmin('/league/BIGDAWGS/admin/teams/team-2');

    expect(await screen.findByTestId('manage-team-inactivate')).toHaveTextContent('Inactivate Second Team');
    fireEvent.click(screen.getByTestId('manage-team-inactivate'));
    expect(inactivateLeagueSquadMock).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('my-team-confirm-inactivate'));

    await waitFor(() => expect(inactivateLeagueSquadMock).toHaveBeenCalledWith(
      expect.objectContaining({ path: { id: 'league-1', squadId: 'team-2' } }),
    ));
  });

  it('keeps an inactive squad read-only and leaves deleting it to a root admin', async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin/teams/team-3');

    expect(await screen.findByTestId('manage-team-inactive')).toBeInTheDocument();
    expect(screen.getByTestId('manage-team-edit')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByTestId('manage-team-inactivate')).not.toBeInTheDocument();
    expect(screen.getByTestId('manage-team-delete')).toBeDisabled();
    expect(screen.getByTestId('manage-team-danger-zone')).toHaveTextContent('Only a root admin can delete Retired Rockets.');
  });

  it('lets a root admin delete an inactive team and returns them to the team list', async () => {
    primeMocks({ isRootAdmin: true });
    deleteLeagueSquadMock.mockResolvedValue(apiSuccess({ success: true }));

    renderAdmin('/league/BIGDAWGS/admin/teams/team-3');

    fireEvent.click(await screen.findByTestId('manage-team-delete'));
    fireEvent.click(await screen.findByTestId('my-team-confirm-delete'));

    await waitFor(() => expect(deleteLeagueSquadMock).toHaveBeenCalledWith(
      expect.objectContaining({ path: { id: 'league-1', squadId: 'team-3' } }),
    ));
    expect(await screen.findByTestId('admin-teams')).toBeInTheDocument();
  });

  it('re-reads the league context after deleting a team, so the active team count is current', async () => {
    primeMocks({ isRootAdmin: true });
    deleteLeagueSquadMock.mockResolvedValue(apiSuccess({ success: true }));

    const { queryClient } = renderAdmin('/league/BIGDAWGS/admin/teams/team-3');
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    fireEvent.click(await screen.findByTestId('manage-team-delete'));
    fireEvent.click(await screen.findByTestId('my-team-confirm-delete'));

    await screen.findByTestId('admin-teams');
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: leagueContextReadsOfEveryLeague()[0] }),
    ));
  });

  it('says the member is not in this league when their squad does not exist, linking back to all members', async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin/teams/missing-team');

    const notFound = await screen.findByTestId('manage-team-not-found');
    expect(notFound).toHaveTextContent("This member isn't in this league");
    expect(within(notFound).getByRole('link', { name: 'All members' })).toHaveAttribute('href', '/league/BIGDAWGS/admin/teams');
  });
});

describe('Commissioner tools › Edit team', () => {
  it('saves the name and icon in one request and returns to the team', async () => {
    primeMocks();
    updateLeagueSquadMock.mockResolvedValue(apiSuccess(updateLeagueSquadData({ ...memberTeam, name: 'Renamed' })));

    renderAdmin('/league/BIGDAWGS/admin/teams/team-2/edit');

    fireEvent.change(await screen.findByTestId('edit-team-name'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByTestId('edit-team-iconKey-toggle'));
    fireEvent.click(screen.getByTestId(`edit-team-iconKey-${TeamIconKey.HELMET_BOLT_MIDNIGHT}`));
    fireEvent.click(screen.getByTestId('edit-team-save'));

    expect(await screen.findByTestId('manage-team-page')).toBeInTheDocument();
    expect(updateLeagueSquadMock).toHaveBeenCalledTimes(1);
    expect(updateLeagueSquadMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1', squadId: 'team-2' },
      body: { name: 'Renamed', iconKey: TeamIconKey.HELMET_BOLT_MIDNIGHT },
    }));
  });

  it('refuses to save a blank name, labelling the field for a commissioner editing someone else\'s', async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin/teams/team-2/edit');

    fireEvent.change(await screen.findByRole('textbox', { name: 'Team name' }), { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('edit-team-save'));

    expect(await screen.findByText('Team name is required.')).toBeInTheDocument();
    expect(updateLeagueSquadMock).not.toHaveBeenCalled();
  });

  it('opens an inactive team\'s edit link with the reason shown and Save off', async () => {
    primeMocks();
    renderAdmin('/league/BIGDAWGS/admin/teams/team-3/edit');

    expect(await screen.findByTestId('edit-team-refused')).toHaveTextContent('This team is inactive, so it takes no changes until an owner joins it again.');
    expect(screen.getByTestId('edit-team-save')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByTestId('edit-team-save'));
    expect(updateLeagueSquadMock).not.toHaveBeenCalled();
  });

  it('opens the edit form while the league is inactive with the reason shown and Save off', async () => {
    primeMocks({ isLeagueActive: false });

    renderAdmin('/league/BIGDAWGS/admin/teams/team-2/edit');

    expect(await screen.findByTestId('edit-team-refused')).toHaveTextContent('This league is inactive, so it takes no changes until a commissioner activates it again.');
    expect(screen.getByTestId('edit-team-save')).toHaveAttribute('aria-disabled', 'true');
  });

  it('shows the league\'s reason when the league and the team are both inactive', async () => {
    primeMocks({ isLeagueActive: false });

    renderAdmin('/league/BIGDAWGS/admin/teams/team-3/edit');

    expect(await screen.findByTestId('edit-team-refused')).toHaveTextContent('This league is inactive, so it takes no changes until a commissioner activates it again.');
    expect(screen.getByTestId('edit-team-refused')).not.toHaveTextContent('This team is inactive');
  });

  it('goes back to the team on Cancel, saving nothing', async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin/teams/team-2/edit');

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(await screen.findByTestId('manage-team-page')).toBeInTheDocument();
    expect(updateLeagueSquadMock).not.toHaveBeenCalled();
  });

  it('says a team that is not in the league is not there, with one way back to the teams', async () => {
    primeMocks();
    getLeagueSquadMock.mockResolvedValue({ error: { error: { code: 'SQUAD_NOT_FOUND', kind: 'NOT_FOUND', message: 'Squad not found' } } });

    renderAdmin('/league/BIGDAWGS/admin/teams/team-9/edit');

    expect(await screen.findByTestId('edit-team-page-not-found')).toHaveTextContent("This member isn't in this league");
    fireEvent.click(screen.getByTestId('edit-team-page-not-found-back'));
    expect(await screen.findByTestId('admin-teams-page')).toBeInTheDocument();
  });
});

describe('Commissioner tools › Invites', () => {
  it('draws neither page, nor reads its teams or members, until the league has loaded', () => {
    primeMocks();
    getLeagueByCodeMock.mockReset().mockReturnValue(new Promise(() => undefined));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <DataMemoryRouter initialEntries={['/league/BIGDAWGS/admin/teams']}>
            <Routes>
              <Route element={<><ManageTeamsPage /><InvitesPage /></>} path="/league/:leagueCode/admin/teams" />
            </Routes>
          </DataMemoryRouter>
        </AuthProvider>
      </QueryClientProvider>,
    );

    expect(screen.queryByTestId('admin-teams')).not.toBeInTheDocument();
    expect(screen.queryByTestId('admin-invites-page')).not.toBeInTheDocument();
    expect(listLeagueSquadsMock).not.toHaveBeenCalled();
    expect(listLeagueMembersMock).not.toHaveBeenCalled();
  });

  it('shows the league invitations under the Invites menu item', async () => {
    primeMocks();

    renderAdmin('/league/BIGDAWGS/admin/invites');

    expect(await screen.findByTestId('admin-invites-page')).toBeInTheDocument();
    expect(await screen.findByTestId('league-invitations')).toBeInTheDocument();
    expect(screen.getByTestId('commissioner-tools-menu-invites')).toHaveAttribute('aria-current', 'page');
  });
});
