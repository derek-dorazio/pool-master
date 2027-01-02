import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LeagueStatus, SquadStatus } from '@poolmaster/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Outlet, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ShellNavigation } from '@/features/app-shell/navigation/shell-navigation';
import { AuthProvider } from '@/features/auth/auth-provider';
import { leagueContextReadsOfEveryLeague } from '@/features/leagues/league-cache';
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
import { Toaster } from '@/features/shared/ui';
import { CommissionerRouteGuard, MemberRouteGuard } from '@/routes/route-guards';
import { DataMemoryRouter } from '@/test/data-memory-router';
import { bindApiMocks } from '@/test/msw-api';
import { ManageTeamPage } from './manage-team-page';

const getUserMock = vi.fn();
const getLeagueByCodeMock = vi.fn();
const getLeagueSquadMock = vi.fn();
const inactivateLeagueSquadMock = vi.fn();
const listLeagueMembersMock = vi.fn();
const listLeagueSquadsMock = vi.fn();
const listSquadOwnerInvitationsMock = vi.fn();
const refreshTokenMock = vi.fn();

bindApiMocks({
  getUser: getUserMock,
  getLeagueByCode: getLeagueByCodeMock,
  getLeagueSquad: getLeagueSquadMock,
  inactivateLeagueSquad: inactivateLeagueSquadMock,
  listLeagueMembers: listLeagueMembersMock,
  listLeagueSquads: listLeagueSquadsMock,
  listSquadOwnerInvitations: listSquadOwnerInvitationsMock,
  refreshToken: refreshTokenMock,
});

const team = buildLeagueSquad({
  id: 'team-2',
  name: 'Second Team',
  members: [buildLeagueSquadMember({ canPromote: true, id: 'team-membership-2', squadId: 'team-2', userId: 'user-2', user: buildMemberUser({ id: 'user-2', name: 'Morgan Member' }) })],
});
const inactiveTeam = buildLeagueSquad({ id: 'team-3', name: 'Retired Rockets', status: SquadStatus.INACTIVE, changeRefusal: 'SQUAD_INACTIVE', members: [], memberCount: 0 });

const LEAGUE_INACTIVE = 'This league is inactive, so it takes no changes until a commissioner activates it again.';

function renderTeam(teamId: string, { isLeagueActive = true }: { isLeagueActive?: boolean } = {}) {
  getUserMock.mockResolvedValue(apiSuccess({ user: buildCurrentUser() }));
  refreshTokenMock.mockResolvedValue({ data: null });
  getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(
    buildLeague({ status: isLeagueActive ? LeagueStatus.ACTIVE : LeagueStatus.INACTIVE }),
    { membership: buildLeagueMembership({ role: 'COMMISSIONER' }) },
  )));
  getLeagueSquadMock.mockImplementation(getLeagueSquadFrom([team, inactiveTeam]));
  listSquadOwnerInvitationsMock.mockResolvedValue(apiSuccess({ invitations: [], sendRefusal: null }));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <DataMemoryRouter initialEntries={[`/league/BIGDAWGS/admin/teams/${teamId}`]}>
          <Routes>
            <Route element={<MemberRouteGuard />}>
              <Route element={<CommissionerRouteGuard />} path="/league/:leagueCode/admin">
                <Route element={<><ShellNavigation /><Outlet /></>}>
                  <Route element={<ManageTeamPage />} path="teams/:teamId" />
                </Route>
              </Route>
            </Route>
          </Routes>
          <Toaster />
        </DataMemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { queryClient };
}

afterEach(() => {
  for (const mock of [getUserMock, getLeagueByCodeMock, getLeagueSquadMock, inactivateLeagueSquadMock, listLeagueMembersMock, listLeagueSquadsMock, listSquadOwnerInvitationsMock, refreshTokenMock]) {
    mock.mockReset();
  }
});

describe('Commissioner tools › Manage team', () => {
  it('shows the team\'s name, icon, owner count, status, owners and an Edit link, under Members with the way back to the list', async () => {
    renderTeam('team-2');

    expect(await screen.findByRole('heading', { level: 1, name: 'Second Team' })).toBeInTheDocument();
    const header = screen.getByTestId('manage-team-page-header');
    expect(header).toHaveTextContent('1 owner');
    expect(header).toHaveTextContent('Active');
    expect(screen.getByTestId('manage-team-general')).toHaveTextContent('Second Team');
    expect(screen.getByTestId('manage-team-edit')).toHaveAttribute('href', '/league/BIGDAWGS/admin/teams/team-2/edit');
    expect(within(screen.getByTestId('manage-team-owners')).getByText('Morgan Member')).toBeInTheDocument();
    expect(screen.getByTestId('commissioner-tools-menu-teams')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('navigation-way-back')).toHaveAttribute('href', '/league/BIGDAWGS/admin/teams');
  });

  it('reads only the team it manages, not every team or the roster', async () => {
    renderTeam('team-2');

    await screen.findByRole('heading', { level: 1 });
    expect(getLeagueSquadMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-2' } }));
    expect(listLeagueSquadsMock).not.toHaveBeenCalled();
    expect(listLeagueMembersMock).not.toHaveBeenCalled();
  });

  it('offers no way to delete a team, active or inactive', async () => {
    renderTeam('team-3');

    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByText(/Delete/)).not.toBeInTheDocument();
  });

  it('inactivates the team, named on its button, only after the commissioner confirms, then reads the league context again', async () => {
    inactivateLeagueSquadMock.mockResolvedValue(apiSuccess(updateLeagueSquadData({ ...team, status: SquadStatus.INACTIVE })));
    const { queryClient } = renderTeam('team-2');
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    const button = await screen.findByTestId('manage-team-inactivate');
    expect(button).toHaveTextContent('Inactivate Second Team');
    fireEvent.click(button);
    const dialog = within(await screen.findByRole('dialog', { name: 'Inactivate Second Team' }));
    expect(dialog.getByText(/its active owners will be removed from this league/)).toBeInTheDocument();
    expect(inactivateLeagueSquadMock).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Inactivate' }));

    await waitFor(() => expect(inactivateLeagueSquadMock).toHaveBeenCalledWith(
      expect.objectContaining({ path: { id: 'league-1', squadId: 'team-2' } }),
    ));
    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Second Team is now inactive');
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: leagueContextReadsOfEveryLeague()[0] }),
    ));
  });

  it('keeps the question open with the API\'s reason when inactivating is refused', async () => {
    inactivateLeagueSquadMock.mockResolvedValue({
      error: { error: { code: 'LEAGUE_LAST_COMMISSIONER_REQUIRED', kind: 'CONFLICT', message: 'x' } },
    });
    renderTeam('team-2');

    fireEvent.click(await screen.findByTestId('manage-team-inactivate'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Inactivate Second Team' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Inactivate' }));

    expect(await dialog.findByText(/commissioner/i, { selector: '[role="alert"], [role="alert"] *' })).toBeInTheDocument();
  });

  it('holds Edit and Invite an owner and Inactivate on an inactive team with the reason', async () => {
    renderTeam('team-3');

    const edit = await screen.findByTestId('manage-team-edit');
    const reason = 'This team is inactive, so it takes no changes until an owner joins it again.';
    expect(edit).toHaveAttribute('aria-disabled', 'true');
    expect(edit).toHaveAccessibleDescription(reason);
    expect(screen.getByTestId('manage-team-owners-invite')).toHaveAccessibleDescription(reason);
    expect(screen.getByTestId('manage-team-inactivate')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('manage-team-inactivate')).toHaveAccessibleDescription(reason);
  });

  it('offers a commissioner the role change on an owner\'s row', async () => {
    renderTeam('team-2');

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Actions for Morgan Member' }));

    expect(await screen.findByRole('menuitem', { name: /^Make commissioner/ })).toBeInTheDocument();
  });

  it('holds Edit, Invite an owner and Inactivate with the reason while the league is inactive', async () => {
    renderTeam('team-2', { isLeagueActive: false });

    for (const testId of ['manage-team-edit', 'manage-team-owners-invite', 'manage-team-inactivate']) {
      expect(await screen.findByTestId(testId)).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByTestId(testId)).toHaveAccessibleDescription(LEAGUE_INACTIVE);
    }
  });

  it('says the member is not in this league when their team does not exist, linking back to all members', async () => {
    renderTeam('missing-team');

    const notFound = await screen.findByTestId('manage-team-page-not-found');
    expect(notFound).toHaveTextContent("This member isn't in this league");
    expect(within(notFound).getByRole('link', { name: 'All members' })).toHaveAttribute('href', '/league/BIGDAWGS/admin/teams');
  });
});
