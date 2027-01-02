import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/features/auth/auth-provider';
import { leagueContextReadsOfEveryLeague } from '@/features/leagues/league-cache';
import {
  apiSuccess,
  buildCurrentUser,
  buildLeagueSquad,
  buildLeagueSquadMember,
  buildMemberUser,
} from '@/features/leagues/test/fixtures';
import { leagueMemberReads } from '@/features/leagues/use-league-members-query';
import { leagueListReads } from '@/features/leagues/use-leagues-query';
import { Toaster, refusalOf, type StatedRefusal } from '@/features/shared/ui';
import type { SquadDto } from '@/lib/api';
import { DataMemoryRouter } from '@/test/data-memory-router';
import { bindApiMocks } from '@/test/msw-api';
import { leagueInvitationReads } from '../use-league-invitations-query';
import { teamReads } from '../use-league-squads-query';
import { teamOwnerInvitationReads } from '../use-team-owner-invitations-query';
import { TeamOwnersSection } from './team-owners-section';

const getUserMock = vi.fn();
const refreshTokenMock = vi.fn();
const listSquadOwnerInvitationsMock = vi.fn();
const createSquadOwnerInvitationMock = vi.fn();
const replaceSquadOwnerMock = vi.fn();
const revokeSquadOwnerInvitationMock = vi.fn();
const removeSquadOwnerMock = vi.fn();
const changeMemberRoleMock = vi.fn();

bindApiMocks({
  getUser: getUserMock,
  refreshToken: refreshTokenMock,
  listSquadOwnerInvitations: listSquadOwnerInvitationsMock,
  createSquadOwnerInvitation: createSquadOwnerInvitationMock,
  replaceSquadOwner: replaceSquadOwnerMock,
  revokeSquadOwnerInvitation: revokeSquadOwnerInvitationMock,
  removeSquadOwner: removeSquadOwnerMock,
  changeMemberRole: changeMemberRoleMock,
});

const viewerOwner = buildLeagueSquadMember();
const coOwner = buildLeagueSquadMember({
  id: 'team-membership-2',
  userId: 'user-2',
  user: buildMemberUser({ id: 'user-2', name: 'Jordan Rivers' }),
});
const twoOwners = buildLeagueSquad({ members: [viewerOwner, coOwner], memberCount: 2 });

const pendingInvite = {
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

function renderOwners({ team = twoOwners, managesLeague = false, leagueRefusal = null, invitations = [], sendRefusal = null }: {
  team?: SquadDto;
  managesLeague?: boolean;
  leagueRefusal?: StatedRefusal | null;
  invitations?: object[];
  sendRefusal?: string | null;
} = {}) {
  getUserMock.mockResolvedValue(apiSuccess({ user: buildCurrentUser() }));
  refreshTokenMock.mockResolvedValue({ data: null });
  listSquadOwnerInvitationsMock.mockResolvedValue(apiSuccess({ invitations, sendRefusal }));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <DataMemoryRouter>
          <TeamOwnersSection
            leagueId="league-1"
            leagueRefusal={leagueRefusal}
            managesLeague={managesLeague}
            team={team}
            teamRefusal={null}
            testId="owners"
          />
          <Toaster />
        </DataMemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  return { invalidatedKeys: () => invalidate.mock.calls.map(([filters]) => (filters as { queryKey?: unknown }).queryKey) };
}

/** What a change to an owner makes stale: the viewer's role and league counts, members, teams and invitations. */
const OWNER_VIEW_READS = [
  ...leagueContextReadsOfEveryLeague(),
  ...leagueListReads(),
  ...leagueMemberReads('league-1'),
  ...teamReads('league-1'),
  ...teamOwnerInvitationReads('league-1'),
];

async function choose(ownerName: string, action: string) {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: `Actions for ${ownerName}` }));
  await user.click(await screen.findByRole('menuitem', { name: new RegExp(`^${action}`) }));
}

async function openMenuItems(ownerName: string) {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: `Actions for ${ownerName}` }));
  return (await screen.findAllByRole('menuitem')).map((item) => item.textContent);
}

afterEach(() => {
  for (const mock of [getUserMock, refreshTokenMock, listSquadOwnerInvitationsMock, createSquadOwnerInvitationMock, replaceSquadOwnerMock, revokeSquadOwnerInvitationMock, removeSquadOwnerMock, changeMemberRoleMock]) {
    mock.mockReset();
  }
});

describe('Team owners', () => {
  it('names each owner, marking only a commissioner', () => {
    renderOwners({ team: buildLeagueSquad({ members: [buildLeagueSquadMember({ leagueRole: 'COMMISSIONER' }), coOwner] }) });

    expect(screen.getByTestId('team-owner-user-1')).toHaveTextContent('Commissioner');
    expect(screen.getByTestId('team-owner-user-2')).toHaveTextContent(/^Jordan Rivers$/);
  });

  it('marks no role beside an owner the API gives no league role', () => {
    renderOwners({ team: buildLeagueSquad({ members: [buildLeagueSquadMember({ leagueRole: null })] }) });

    expect(screen.getByTestId('team-owner-user-1')).toHaveTextContent(/^Casey Commissioner$/);
  });

  it('says a team with no owners has none', () => {
    renderOwners({ team: buildLeagueSquad({ members: [], memberCount: 0 }) });

    expect(screen.getByTestId('owners')).toHaveTextContent('Casey Crushers has no owners.');
  });

  it('offers a member replacing and removing another owner, never replacing themselves, and no role change', async () => {
    renderOwners();
    await waitFor(() => expect(getUserMock).toHaveBeenCalled());

    expect(await openMenuItems('Jordan Rivers')).toEqual(['Replace owner', 'Remove owner']);
    await userEvent.keyboard('{Escape}');
    expect(await openMenuItems(viewerOwner.user.name)).toEqual(['Remove owner']);
  });

  it('offers a viewer who manages the league the role change the API says each seat takes', async () => {
    renderOwners({
      managesLeague: true,
      team: buildLeagueSquad({ members: [
        buildLeagueSquadMember({ canPromote: false, canDemote: true }),
        { ...coOwner, canPromote: true, canDemote: false },
      ] }),
    });
    await waitFor(() => expect(getUserMock).toHaveBeenCalled());

    expect(await openMenuItems('Jordan Rivers')).toContain('Make commissioner');
    await userEvent.keyboard('{Escape}');
    expect(await openMenuItems(viewerOwner.user.name)).toContain('Remove as commissioner');
  });

  it('makes an owner a commissioner at once, without asking, and says so', async () => {
    changeMemberRoleMock.mockResolvedValue(apiSuccess({ membership: { role: 'COMMISSIONER' } }));
    renderOwners({ managesLeague: true, team: buildLeagueSquad({ members: [viewerOwner, { ...coOwner, canPromote: true }] }) });

    await choose('Jordan Rivers', 'Make commissioner');

    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Jordan Rivers is now a commissioner');
    expect(changeMemberRoleMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', userId: 'user-2' }, body: { role: 'COMMISSIONER' } }));
  });

  it('asks before removing the commissioner role, and keeps the question open with the API\'s reason when refused', async () => {
    changeMemberRoleMock.mockResolvedValue({ error: { error: { code: 'LEAGUE_LAST_COMMISSIONER_REQUIRED', kind: 'CONFLICT', message: 'x' } } });
    renderOwners({ managesLeague: true, team: buildLeagueSquad({ members: [viewerOwner, { ...coOwner, canDemote: true }] }) });

    await choose('Jordan Rivers', 'Remove as commissioner');
    const dialog = within(await screen.findByRole('dialog', { name: 'Remove as commissioner' }));
    expect(changeMemberRoleMock).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Remove as commissioner' }));

    await waitFor(() => expect(changeMemberRoleMock).toHaveBeenCalledWith(expect.objectContaining({ body: { role: 'MEMBER' } })));
    expect(screen.getByRole('dialog', { name: 'Remove as commissioner' })).toBeInTheDocument();
  });

  it('removes an owner after asking, warning that it takes them out of the league', async () => {
    removeSquadOwnerMock.mockResolvedValue(apiSuccess({ membership: coOwner }));
    renderOwners();

    await choose('Jordan Rivers', 'Remove owner');
    const dialog = within(await screen.findByRole('dialog', { name: 'Remove owner' }));
    expect(dialog.getByText(/will stop being an owner and will leave this league/)).toBeInTheDocument();
    expect(removeSquadOwnerMock).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Remove' }));

    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Jordan Rivers removed');
    expect(removeSquadOwnerMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-1', userId: 'user-2' } }));
  });

  it('says the only owner cannot be removed, in the question, when the API refuses', async () => {
    removeSquadOwnerMock.mockResolvedValue({ error: { error: { code: 'SQUAD_OWNER_REMOVE_REQUIRES_MULTIPLE_OWNERS', kind: 'CONFLICT', message: 'x' } } });
    renderOwners({ team: buildLeagueSquad({ members: [viewerOwner] }) });

    await choose(viewerOwner.user.name, 'Remove owner');
    const dialog = within(await screen.findByRole('dialog', { name: 'Remove owner' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Remove' }));

    expect(await dialog.findByText('The only active owner cannot be removed. Leave the league, or have a commissioner make the team inactive.')).toBeInTheDocument();
  });

  it('invites an owner from a dialog and says the invite was sent', async () => {
    createSquadOwnerInvitationMock.mockResolvedValue(apiSuccess({ invitation: { ...pendingInvite, email: 'friend@example.com' } }));
    renderOwners();

    fireEvent.click(screen.getByTestId('owners-invite'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Invite an owner' }));
    fireEvent.change(dialog.getByRole('textbox', { name: /^Co-owner email/ }), { target: { value: ' friend@example.com ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Invite' }));

    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Co-owner invite sent to friend@example.com');
    expect(createSquadOwnerInvitationMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-1' }, body: { email: 'friend@example.com' } }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('replaces an owner only after the replacement email is typed and the question confirmed', async () => {
    replaceSquadOwnerMock.mockResolvedValue(apiSuccess({ invitation: { ...pendingInvite, email: 'new@example.com', replacementForUserId: 'user-2' } }));
    renderOwners();
    await waitFor(() => expect(getUserMock).toHaveBeenCalled());

    await choose('Jordan Rivers', 'Replace owner');
    const dialog = within(await screen.findByRole('dialog', { name: 'Replace Jordan Rivers' }));
    fireEvent.change(dialog.getByRole('textbox', { name: /^Replacement owner email/ }), { target: { value: 'new@example.com' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Replace' }));
    const question = within(await screen.findByRole('dialog', { name: 'Replace owner' }));
    expect(question.getByText(/new@example.com is invited to take their place/)).toBeInTheDocument();
    expect(replaceSquadOwnerMock).not.toHaveBeenCalled();
    fireEvent.click(question.getByRole('button', { name: 'Replace' }));

    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Owner replaced. Invite sent to new@example.com');
    expect(replaceSquadOwnerMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', squadId: 'team-1', userId: 'user-2' }, body: { email: 'new@example.com' } }));
  });

  it('lists this team\'s invitations in words, marking a replacement, and leaves out another team\'s', async () => {
    renderOwners({ invitations: [{ ...pendingInvite, replacementForUserId: 'user-2' }, { ...pendingInvite, id: 'other', squadId: 'team-2' }] });

    const invite = await screen.findByTestId('team-owner-invitation-owner-invite-1');
    expect(invite).toHaveTextContent('Pending · Replacement invite');
    expect(screen.queryByTestId('team-owner-invitation-other')).not.toBeInTheDocument();
  });

  it('revokes a pending invite only after asking, and says whose was cancelled', async () => {
    revokeSquadOwnerInvitationMock.mockResolvedValue(apiSuccess({ invitation: { ...pendingInvite, status: 'REVOKED' } }));
    renderOwners({ invitations: [pendingInvite] });

    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Revoke this invite?' }));
    expect(dialog.getByText('The invite link sent to pending@example.com stops working.')).toBeInTheDocument();
    expect(revokeSquadOwnerInvitationMock).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Revoke' }));

    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Invite for pending@example.com cancelled');
    expect(revokeSquadOwnerInvitationMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', invitationId: 'owner-invite-1' } }));
  });

  it('lists only invitations the API says are still open', async () => {
    renderOwners({ invitations: [pendingInvite, { ...pendingInvite, id: 'used', status: 'ACCEPTED', canRevoke: false }] });

    await screen.findByTestId('team-owner-invitation-owner-invite-1');
    expect(screen.queryByTestId('team-owner-invitation-used')).not.toBeInTheDocument();
  });

  it('holds Invite an owner and the rows\' writes with the reason while the league takes no changes', async () => {
    renderOwners({ leagueRefusal: refusalOf('LeagueChangeRefusal', 'LEAGUE_INACTIVE') });
    await waitFor(() => expect(getUserMock).toHaveBeenCalled());

    expect(screen.getByTestId('owners-invite')).toHaveAttribute('aria-disabled', 'true');
    const items = await openMenuItems('Jordan Rivers');
    expect(items).toHaveLength(2);
    for (const item of screen.getAllByRole('menuitem')) {
      expect(item).toHaveAttribute('aria-disabled', 'true');
    }
  });

  it('holds Invite an owner and Replace owner with the reason once the league has sent the day\'s invitation emails, and still lets an owner be removed', async () => {
    renderOwners({ sendRefusal: 'DAILY_LIMIT_REACHED' });

    const invite = await screen.findByRole('button', { name: 'Invite an owner', description: 'This league has sent all the invitation emails it can today. Try again tomorrow.' });
    expect(invite).toHaveAttribute('aria-disabled', 'true');
    await openMenuItems('Jordan Rivers');
    expect(screen.getByRole('menuitem', { name: /Replace owner/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: /Remove owner/ })).not.toHaveAttribute('aria-disabled');
  });

  it('warns that invitations could not be loaded, keeping the owners, rather than showing none', async () => {
    getUserMock.mockResolvedValue(apiSuccess({ user: buildCurrentUser() }));
    renderOwners();
    listSquadOwnerInvitationsMock.mockRejectedValue(new Error('Invitations unavailable'));

    expect(await screen.findByTestId('owners-invitations-error')).toHaveTextContent('invitations for Casey Crushers could not be loaded');
    expect(screen.getByText('Jordan Rivers')).toBeInTheDocument();
  });

  it('reads the viewer\'s own role, the leagues, members, teams and invitations again after a commissioner steps down', async () => {
    changeMemberRoleMock.mockResolvedValue(apiSuccess({ membership: { role: 'MEMBER' } }));
    const { invalidatedKeys } = renderOwners({ managesLeague: true, team: buildLeagueSquad({ members: [buildLeagueSquadMember({ canDemote: true }), coOwner] }) });

    await choose(viewerOwner.user.name, 'Remove as commissioner');
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Remove as commissioner' })).getByRole('button', { name: 'Remove as commissioner' }));

    await waitFor(() => expect(invalidatedKeys()).toEqual(expect.arrayContaining(OWNER_VIEW_READS)));
  });

  it('reads the viewer\'s own role, the leagues, members, teams and invitations again after making a commissioner', async () => {
    changeMemberRoleMock.mockResolvedValue(apiSuccess({ membership: { role: 'COMMISSIONER' } }));
    const { invalidatedKeys } = renderOwners({ managesLeague: true, team: buildLeagueSquad({ members: [viewerOwner, { ...coOwner, canPromote: true }] }) });

    await choose('Jordan Rivers', 'Make commissioner');

    await waitFor(() => expect(invalidatedKeys()).toEqual(expect.arrayContaining(OWNER_VIEW_READS)));
  });

  it('reads the viewer\'s own role, the leagues, members, teams and invitations again after removing an owner', async () => {
    removeSquadOwnerMock.mockResolvedValue(apiSuccess({ membership: coOwner }));
    const { invalidatedKeys } = renderOwners();

    await choose('Jordan Rivers', 'Remove owner');
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Remove owner' })).getByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(invalidatedKeys()).toEqual(expect.arrayContaining(OWNER_VIEW_READS)));
  });

  it('reads both invitation lists again after inviting an owner, and nothing of who is in the league, since nobody joins until they accept', async () => {
    createSquadOwnerInvitationMock.mockResolvedValue(apiSuccess({ invitation: pendingInvite }));
    const { invalidatedKeys } = renderOwners();

    fireEvent.click(screen.getByTestId('owners-invite'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Invite an owner' }));
    fireEvent.change(dialog.getByRole('textbox', { name: /^Co-owner email/ }), { target: { value: 'friend@example.com' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Invite' }));

    await waitFor(() => expect(invalidatedKeys()).toEqual([...teamOwnerInvitationReads('league-1'), ...leagueInvitationReads('league-1')]));
  });

  it('reads the owner views and the league\'s invitations again after replacing an owner', async () => {
    replaceSquadOwnerMock.mockResolvedValue(apiSuccess({ invitation: pendingInvite }));
    const { invalidatedKeys } = renderOwners();
    await waitFor(() => expect(getUserMock).toHaveBeenCalled());

    await choose('Jordan Rivers', 'Replace owner');
    const dialog = within(await screen.findByRole('dialog', { name: 'Replace Jordan Rivers' }));
    fireEvent.change(dialog.getByRole('textbox', { name: /^Replacement owner email/ }), { target: { value: 'new@example.com' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Replace' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Replace owner' })).getByRole('button', { name: 'Replace' }));

    await waitFor(() => expect(invalidatedKeys()).toEqual(expect.arrayContaining([...OWNER_VIEW_READS, ...leagueInvitationReads('league-1')])));
  });

  it.each([
    ['saved', apiSuccess({ invitation: { ...pendingInvite, status: 'REVOKED' } })],
    ['refused', { error: { error: { code: 'SQUAD_OWNER_INVITATION_NOT_PENDING', kind: 'CONFLICT', message: 'x' } } }],
  ])('reads the invitations again after a revoke is %s', async (_outcome, answer) => {
    revokeSquadOwnerInvitationMock.mockResolvedValue(answer);
    const { invalidatedKeys } = renderOwners({ invitations: [pendingInvite] });

    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Revoke this invite?' })).getByRole('button', { name: 'Revoke' }));

    await waitFor(() => expect(invalidatedKeys()).toEqual(expect.arrayContaining(teamOwnerInvitationReads('league-1'))));
  });

  it.each([
    ['a viewer who does not manage the league', false, true],
    ['a manager, when the API says the seat takes neither', true, false],
  ])('offers no role change to %s', async (_who, managesLeague, seatTakesChange) => {
    renderOwners({ managesLeague, team: buildLeagueSquad({ members: [viewerOwner, { ...coOwner, canPromote: seatTakesChange, canDemote: seatTakesChange }] }) });
    await waitFor(() => expect(getUserMock).toHaveBeenCalled());

    const items = await openMenuItems('Jordan Rivers');

    expect(items.join()).not.toMatch(/commissioner/i);
  });
});
