/**
 * #292 — the squad routes under `/leagues/:id/squads` now declare their gates as route
 * `preHandler`s instead of leaving every check to `SquadService`: league membership to read,
 * ownership of the squad (or the league's commissionership, access rule A7) to act for it,
 * the commissioner gate to inactivate, and the root-admin guard to delete.
 *
 * Real HTTP through the generated SDK against a spawned server, because a route-level gate is only
 * observable there. Each refused write also re-reads the squad, so a 403 that still wrote fails:
 * a hook that sends its refusal without awaiting it lets Fastify run the handler anyway.
 */
import {
  acceptInvitation,
  createLeagueSquad,
  createSquadOwnerInvitation,
  listSquadOwnerInvitations,
  revokeSquadOwnerInvitation,
  deleteLeagueSquad,
  generateInviteLink,
  getLeagueSquad,
  inactivateLeagueSquad,
  listLeagueSquadNames,
  listLeagueSquads,
  updateLeagueSquad,
} from '@poolmaster/contract/sdk';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin } from './builders';
import type { RegisteredUserContext } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';
import { SquadStatus } from '@poolmaster/shared/domain';
import { SquadNameListResponseSchema } from '@poolmaster/shared/dto';
import { expectMatchesSchema } from '../support/expect-matches-schema';

afterEach(async () => {
  await cleanupFunctionalData();
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

async function joinLeague(commissioner: RegisteredUserContext, leagueId: string, user: RegisteredUserContext) {
  const inviteLink = await generateInviteLink({
    client: commissioner.client,
    path: { id: leagueId },
    body: { maxUses: 1 },
  });
  const accepted = await acceptInvitation({
    client: user.client,
    body: { inviteCode: inviteLink.data.invitation.inviteCode },
  });
  expect(accepted.data.membership.userId).toBe(user.userId);
}

async function squadOf(leagueId: string, userId: string) {
  const squad = await getFunctionalPrisma().squad.findFirst({
    where: { leagueId, createdBy: userId, status: SquadStatus.ACTIVE },
  });
  if (!squad) {
    throw new Error(`Expected ${userId} to own an active squad in ${leagueId}.`);
  }
  return squad;
}

/** A league with its commissioner, two members who each own their default squad, and an outsider. */
async function buildLeagueWithTwoOwners() {
  const { league, commissioner } = await buildLeagueWithCommissioner({
    displayName: 'Squad Authz Commissioner',
    leagueName: 'Squad Authorization League',
  });
  const owner = await buildRegisteredUser({ displayName: 'Squad Authz Owner' });
  const otherOwner = await buildRegisteredUser({ displayName: 'Squad Authz Other Owner' });
  const outsider = await buildRegisteredUser({ displayName: 'Squad Authz Outsider' });
  await joinLeague(commissioner, league.id, owner);
  await joinLeague(commissioner, league.id, otherOwner);
  const ownerSquad = await squadOf(league.id, owner.userId);
  return { league, commissioner, owner, otherOwner, outsider, ownerSquad };
}

async function expectSquadName(squadId: string, name: string) {
  const reread = await getFunctionalPrisma().squad.findUnique({ where: { id: squadId } });
  expect(reread?.name).toBe(name);
  expect(reread?.status).toBe(SquadStatus.ACTIVE);
}

describe('SDK Functional: squad route authorization (#292)', () => {
  it('lets the squad\'s owner rename it', async () => {
    const { league, owner, ownerSquad } = await buildLeagueWithTwoOwners();
    const response = await updateLeagueSquad({
      throwOnError: false,
      client: owner.client,
      path: { id: league.id, squadId: ownerSquad.id },
      body: { name: 'Renamed By Owner' },
    });
    expect(response.response?.status).toBe(200);
    await expectSquadName(ownerSquad.id, 'Renamed By Owner');
  });

  it('lets the league commissioner rename a member\'s squad (access rule A7)', async () => {
    const { league, commissioner, ownerSquad } = await buildLeagueWithTwoOwners();
    const response = await updateLeagueSquad({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id, squadId: ownerSquad.id },
      body: { name: 'Renamed By Commissioner' },
    });
    expect(response.response?.status).toBe(200);
    await expectSquadName(ownerSquad.id, 'Renamed By Commissioner');
  });

  it('refuses a league member renaming another member\'s squad with 403, and the name does not change', async () => {
    const { league, otherOwner, ownerSquad } = await buildLeagueWithTwoOwners();
    const response = await updateLeagueSquad({
      throwOnError: false,
      client: otherOwner.client,
      path: { id: league.id, squadId: ownerSquad.id },
      body: { name: 'Hijacked' },
    });
    expectFunctionalError(response, { status: 403, code: 'SQUAD_OWNER_REQUIRED' });
    await expectSquadName(ownerSquad.id, ownerSquad.name);
  });

  it('refuses an outsider renaming a squad with 403, and the name does not change', async () => {
    const { league, outsider, ownerSquad } = await buildLeagueWithTwoOwners();
    const response = await updateLeagueSquad({
      throwOnError: false,
      client: outsider.client,
      path: { id: league.id, squadId: ownerSquad.id },
      body: { name: 'Hijacked' },
    });
    expectFunctionalError(response, { status: 403, code: 'LEAGUE_MEMBERSHIP_REQUIRED' });
    await expectSquadName(ownerSquad.id, ownerSquad.name);
  });

  it('answers 404 when the path pairs a league with a squad from another league', async () => {
    const { owner, ownerSquad } = await buildLeagueWithTwoOwners();
    const { league: otherLeague, commissioner: otherCommissioner } = await buildLeagueWithCommissioner({
      displayName: 'Other League Commissioner',
      leagueName: 'Other Squad League',
    });
    await joinLeague(otherCommissioner, otherLeague.id, owner);
    const response = await updateLeagueSquad({
      throwOnError: false,
      client: owner.client,
      path: { id: otherLeague.id, squadId: ownerSquad.id },
      body: { name: 'Cross League' },
    });
    expectFunctionalError(response, { status: 404, code: 'SQUAD_NOT_FOUND' });
    await expectSquadName(ownerSquad.id, ownerSquad.name);
  });

  it('refuses an outsider reading the league\'s squads, one, all or their names, with 403', async () => {
    const { league, outsider, ownerSquad } = await buildLeagueWithTwoOwners();
    const list = await listLeagueSquads({ throwOnError: false, client: outsider.client, path: { id: league.id } });
    expectFunctionalError(list, { status: 403, code: 'LEAGUE_MEMBERSHIP_REQUIRED' });
    const names = await listLeagueSquadNames({ throwOnError: false, client: outsider.client, path: { id: league.id } });
    expectFunctionalError(names, { status: 403, code: 'LEAGUE_MEMBERSHIP_REQUIRED' });
    const one = await getLeagueSquad({ throwOnError: false, client: outsider.client, path: { id: league.id, squadId: ownerSquad.id } });
    expectFunctionalError(one, { status: 403, code: 'LEAGUE_MEMBERSHIP_REQUIRED' });
  });

  it('lists a member every squad of the league by its id and name alone', async () => {
    const { league, otherOwner, ownerSquad } = await buildLeagueWithTwoOwners();
    const response = await listLeagueSquadNames({ throwOnError: false, client: otherOwner.client, path: { id: league.id } });
    const { squads } = expectMatchesSchema(SquadNameListResponseSchema, response.data);
    expect(squads.length).toBeGreaterThanOrEqual(2);
    expect(squads).toContainEqual({ id: ownerSquad.id, name: ownerSquad.name });
  });

  it('lets a member read another member\'s squad', async () => {
    const { league, otherOwner, ownerSquad } = await buildLeagueWithTwoOwners();
    const response = await getLeagueSquad({ throwOnError: false, client: otherOwner.client, path: { id: league.id, squadId: ownerSquad.id } });
    expect(response.response?.status).toBe(200);
    expect(response.data?.squad.id).toBe(ownerSquad.id);
  });

  it('refuses an outsider creating a squad with 403 from the league gate', async () => {
    const { league, outsider } = await buildLeagueWithTwoOwners();
    const response = await createLeagueSquad({
      throwOnError: false,
      client: outsider.client,
      path: { id: league.id },
      body: { name: 'Outsider Squad' },
    });
    expectFunctionalError(response, { status: 403, code: 'LEAGUE_MEMBERSHIP_REQUIRED' });
  });

  it('refuses a squad\'s own owner inactivating it with 403, and it stays active (commissioner only)', async () => {
    const { league, owner, ownerSquad } = await buildLeagueWithTwoOwners();
    const response = await inactivateLeagueSquad({
      throwOnError: false,
      client: owner.client,
      path: { id: league.id, squadId: ownerSquad.id },
    });
    expectFunctionalError(response, { status: 403, code: 'LEAGUE_PERMISSION_DENIED' });
    await expectSquadName(ownerSquad.id, ownerSquad.name);
  });

  it('refuses the commissioner deleting a squad with 403, and the squad survives (root admin only)', async () => {
    const { league, commissioner, ownerSquad } = await buildLeagueWithTwoOwners();
    const response = await deleteLeagueSquad({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id, squadId: ownerSquad.id },
    });
    expectFunctionalError(response, { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
    await expectSquadName(ownerSquad.id, ownerSquad.name);
  });
});

/**
 * #2410 — the co-owner invitation routes that name no team in their path decide access rule A7
 * in their gates too: who sees which invitations, and who may revoke one.
 */
describe('SDK Functional: co-owner invitation route authorization (#2410)', () => {
  async function leagueWithInvitations() {
    const setup = await buildLeagueWithTwoOwners();
    const otherSquad = await squadOf(setup.league.id, setup.otherOwner.userId);
    const invite = async (squadId: string, email: string) => {
      const created = await createSquadOwnerInvitation({
        throwOnError: false,
        client: setup.commissioner.client,
        path: { id: setup.league.id, squadId },
        body: { email },
      });
      expect(created.response?.status).toBe(201);
      return created.data?.invitation.id as string;
    };
    const ownerInvite = await invite(setup.ownerSquad.id, `owner-invite-${Date.now()}@example.test`);
    const otherInvite = await invite(otherSquad.id, `other-invite-${Date.now()}@example.test`);
    return { ...setup, ownerInvite, otherInvite };
  }

  const invitationIds = (response: Awaited<ReturnType<typeof listSquadOwnerInvitations>>) =>
    (response.data?.invitations ?? []).map((invitation) => invitation.id).sort();

  it('shows the commissioner and a root admin every team\'s invitations, and an owner only their own team\'s', async () => {
    const { league, commissioner, owner, outsider, ownerInvite, otherInvite } = await leagueWithInvitations();
    await promoteToRootAdmin(outsider);

    const forCommissioner = await listSquadOwnerInvitations({ client: commissioner.client, path: { id: league.id } });
    const forRootAdmin = await listSquadOwnerInvitations({ client: outsider.client, path: { id: league.id } });
    const forOwner = await listSquadOwnerInvitations({ client: owner.client, path: { id: league.id } });

    expect(invitationIds(forCommissioner)).toEqual([ownerInvite, otherInvite].sort());
    expect(invitationIds(forRootAdmin)).toEqual([ownerInvite, otherInvite].sort());
    expect(invitationIds(forOwner)).toEqual([ownerInvite]);
  });

  it('refuses an outsider listing the league\'s invitations with 403', async () => {
    const { league, outsider } = await leagueWithInvitations();
    const response = await listSquadOwnerInvitations({ throwOnError: false, client: outsider.client, path: { id: league.id } });
    expectFunctionalError(response, { status: 403, code: 'LEAGUE_MEMBERSHIP_REQUIRED' });
  });

  it('refuses an owner revoking another team\'s invitation with 403, and it stays pending', async () => {
    const { league, owner, otherInvite } = await leagueWithInvitations();
    const response = await revokeSquadOwnerInvitation({ throwOnError: false, client: owner.client, path: { id: league.id, invitationId: otherInvite } });
    expectFunctionalError(response, { status: 403, code: 'SQUAD_OWNER_SCOPE_FORBIDDEN' });
    const reread = await getFunctionalPrisma().squadOwnerInvitation.findUnique({ where: { id: otherInvite } });
    expect(reread?.status).toBe('PENDING');
  });

  it('lets an owner revoke their own team\'s invitation, and the commissioner and a root admin any team\'s', async () => {
    const { league, commissioner, owner, outsider, ownerInvite, otherInvite } = await leagueWithInvitations();
    await promoteToRootAdmin(outsider);
    const third = await createSquadOwnerInvitation({
      client: commissioner.client,
      path: { id: league.id, squadId: (await squadOf(league.id, owner.userId)).id },
      body: { email: `third-invite-${Date.now()}@example.test` },
    });

    const byOwner = await revokeSquadOwnerInvitation({ client: owner.client, path: { id: league.id, invitationId: ownerInvite } });
    const byCommissioner = await revokeSquadOwnerInvitation({ client: commissioner.client, path: { id: league.id, invitationId: otherInvite } });
    const byRootAdmin = await revokeSquadOwnerInvitation({ client: outsider.client, path: { id: league.id, invitationId: third.data.invitation.id } });

    expect([byOwner, byCommissioner, byRootAdmin].map((response) => response.data.invitation.status)).toEqual(['REVOKED', 'REVOKED', 'REVOKED']);
  });

  it('answers 404 for an invitation that is not in the path\'s league', async () => {
    const { commissioner, otherInvite } = await leagueWithInvitations();
    const { league: otherLeague, commissioner: otherCommissioner } = await buildLeagueWithCommissioner({
      displayName: 'Other Invitation Commissioner',
      leagueName: 'Other Invitation League',
    });
    expect(commissioner.userId).not.toBe(otherCommissioner.userId);
    const response = await revokeSquadOwnerInvitation({ throwOnError: false, client: otherCommissioner.client, path: { id: otherLeague.id, invitationId: otherInvite } });
    expectFunctionalError(response, { status: 404, code: 'SQUAD_OWNER_INVITATION_NOT_FOUND' });
  });
});
