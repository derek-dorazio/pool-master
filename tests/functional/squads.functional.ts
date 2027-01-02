import {
  acceptInvitation,
  acceptTeamOwnerInvitation,
  createLeagueSquad,
  createSquadOwnerInvitation,
  generateInviteLink,
  getTeamOwnerInvitationPreview,
  loginUser,
  listLeagueSquads,
  listLeagues,
  registerWithTeamOwnerInvitation,
  leaveLeague,
} from '@poolmaster/contract/sdk';
import { TeamOwnerInvitationPreviewResponseSchema } from '@poolmaster/shared/dto';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { randomUUID } from 'node:crypto';
import { buildLeagueWithCommissioner, buildRegisteredUser } from './builders';
import {
  cleanupFunctionalData,
  createAuthenticatedClient,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
  getSdkClient,
} from './setup';
import { SquadStatus } from '@poolmaster/shared/domain';

afterEach(async () => {
  await cleanupFunctionalData();
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: Squads', () => {
  /**
   * #217 — register against a squad-owner invitation and accept it, in one request.
   *
   * The flow for an invited email with no PoolMaster account, which `acceptTeamOwnerInvitation`
   * cannot serve because it requires an authenticated caller. Exercised here rather than only in
   * unit tests because the point is the end-to-end result: the stranger ends up signed in, in the
   * league, and on the squad they were invited to.
   */
  describe('register with a team-owner invitation (#217)', () => {
    it('registers a stranger, joins them to the league and squad, and signs them in', async () => {
      const { league, commissioner, commissionerClient } = await buildLeagueWithCommissioner({
        displayName: 'Owner Invite Commissioner',
        leagueName: 'Owner Invite League',
      });

      const squadsResponse = await listLeagueSquads({
        client: commissionerClient,
        path: { id: league.id },
      });
      const commissionerSquadId = squadsResponse.data.squads[0]?.id;
      expect(commissionerSquadId).toBeTruthy();

      const inviteEmail = `stranger-${randomUUID().slice(0, 8)}@functional.test`;
      const inviteResponse = await createSquadOwnerInvitation({
        client: commissionerClient,
        path: { id: league.id, squadId: commissionerSquadId },
        body: { email: inviteEmail },
      });

      expect(inviteResponse.data.invitation.status).toBe('PENDING');
      const inviteCode = inviteResponse.data.invitation.inviteCode;

      const preview = await getTeamOwnerInvitationPreview({ client: getSdkClient(), path: { inviteCode } });
      expect(expectMatchesSchema(TeamOwnerInvitationPreviewResponseSchema, preview.data).invitation.status).toBe('PENDING');

      const password = 'Stranger-pass-1!';
      const registerResponse = await registerWithTeamOwnerInvitation({
        client: getSdkClient(),
        body: {
          inviteCode,
          username: `stranger-${randomUUID().slice(0, 8)}`,
          password,
          firstName: 'Sam',
          lastName: 'Stranger',
        },
      });

      expect(registerResponse.data.user.email).toBe(inviteEmail);
      expect(registerResponse.data.tokens.accessToken).toBeTruthy();
      const newUserId = registerResponse.data.user.id;

      // In the league, on the invited squad, in one request.
      const membership = await getFunctionalPrisma().leagueMembership.findFirstOrThrow({
        where: { leagueId: league.id, userId: newUserId },
      });
      expect(membership.status).toBe('ACTIVE');
      expect(membership.role).toBe('MEMBER');

      const squadMembership = await getFunctionalPrisma().squadMembership.findFirstOrThrow({
        where: { leagueId: league.id, userId: newUserId },
      });
      expect(squadMembership.status).toBe('ACTIVE');
      // The invited squad — a co-owner, not a squad of their own. This is the only way two people
      // share one squad, because SquadMembership is unique on (leagueId, userId).
      expect(squadMembership.squadId).toBe(commissionerSquadId);

      // The returned session is usable, and the password they chose works for a real login.
      const loginResponse = await loginUser({
        client: getSdkClient(),
        body: { identifier: inviteEmail, password },
      });
      expect(loginResponse.data.user.id).toBe(newUserId);

      expect(commissioner.userId).not.toBe(newUserId);
    });

    it('invites an address that has an account without adding it to the team, refuses registering it again, and seats it when it signs in and accepts', async () => {
      const { league, commissionerClient } = await buildLeagueWithCommissioner({
        displayName: 'Existing User Commissioner',
        leagueName: 'Existing User League',
      });
      const existing = await buildRegisteredUser({ displayName: 'Already Registered' });

      const squadsResponse = await listLeagueSquads({
        client: commissionerClient,
        path: { id: league.id },
      });
      const commissionerSquadId = squadsResponse.data.squads[0]?.id;

      const inviteResponse = await createSquadOwnerInvitation({
        client: commissionerClient,
        path: { id: league.id, squadId: commissionerSquadId },
        body: { email: existing.email },
      });

      expect(inviteResponse.data.invitation.status).toBe('PENDING');
      const owners = () => getFunctionalPrisma().squadMembership.count({ where: { squadId: commissionerSquadId, userId: existing.userId, status: 'ACTIVE' } });
      expect(await owners()).toBe(0);
      expect((await listLeagues({ client: existing.client })).data.leagues).toEqual([]);

      const registerResponse = await registerWithTeamOwnerInvitation({
        throwOnError: false,
        client: getSdkClient(),
        body: {
          inviteCode: inviteResponse.data.invitation.inviteCode,
          username: `dupe-${randomUUID().slice(0, 8)}`,
          password: 'Dupe-pass-1!',
          firstName: 'Dupe',
          lastName: 'User',
        },
      });

      expectFunctionalError(registerResponse, {
        status: 409,
        code: 'SQUAD_OWNER_INVITATION_ACCOUNT_EXISTS',
      });

      const accepted = await acceptTeamOwnerInvitation({ client: existing.client, body: { inviteCode: inviteResponse.data.invitation.inviteCode } });
      expect(accepted.data.invitation.status).toBe('ACCEPTED');
      expect(await owners()).toBe(1);
    });
  });

  /**
   * A team can go inactive without the inactivate endpoint: a commissioner removing its last owner
   * from the league does it. Its pending co-owner invitations close with it, the same as when the
   * team is inactivated directly, so none can bring the team back (#488) and none keeps blocking
   * its address from an invitation to another team (#529).
   */
  describe('a pending co-owner invitation to a team that lost its last owner', () => {
    async function buildTeamLeftOwnerless() {
      const { league, commissioner } = await buildLeagueWithCommissioner({
        displayName: 'Ownerless Commissioner',
        leagueName: 'Ownerless Team League',
      });
      const member = await buildRegisteredUser({ displayName: 'Departing Owner' });
      const link = await generateInviteLink({
        client: commissioner.client,
        path: { id: league.id },
        body: { maxUses: 1 },
      });
      await acceptInvitation({
        client: member.client,
        body: { inviteCode: link.data.invitation.inviteCode },
      });
      const memberSquad = await getFunctionalPrisma().squad.findFirstOrThrow({
        where: { leagueId: league.id, createdBy: member.userId },
      });

      const inviteEmail = `coowner-${randomUUID().slice(0, 8)}@functional.test`;
      const invite = await createSquadOwnerInvitation({
        client: commissioner.client,
        path: { id: league.id, squadId: memberSquad.id },
        body: { email: inviteEmail },
      });
      expect(invite.data.invitation.status).toBe('PENDING');

      // The team's only owner leaves the league, which inactivates the team.
      const left = await leaveLeague({ throwOnError: false, client: member.client, path: { id: league.id } });
      expect(left.response?.status).toBeLessThan(300);
      const inactive = await getFunctionalPrisma().squad.findUniqueOrThrow({ where: { id: memberSquad.id } });
      expect(inactive.status).toBe(SquadStatus.INACTIVE);

      return {
        league,
        commissioner,
        inviteId: invite.data.invitation.id,
        inviteCode: invite.data.invitation.inviteCode,
        inviteEmail,
        squadId: memberSquad.id,
      };
    }

    it('revokes the invitation when the team goes inactive', async () => {
      const { inviteId } = await buildTeamLeftOwnerless();

      const invitation = await getFunctionalPrisma().squadOwnerInvitation.findUniqueOrThrow({
        where: { id: inviteId },
      });
      expect(invitation.status).toBe('REVOKED');
    });

    it('lets the same address be invited to another team in the league straight away', async () => {
      const { league, commissioner, inviteEmail, squadId } = await buildTeamLeftOwnerless();
      const otherSquad = await getFunctionalPrisma().squad.findFirstOrThrow({
        where: { leagueId: league.id, status: SquadStatus.ACTIVE, id: { not: squadId } },
      });

      const reinvite = await createSquadOwnerInvitation({
        throwOnError: false,
        client: commissioner.client,
        path: { id: league.id, squadId: otherSquad.id },
        body: { email: inviteEmail },
      });

      expect(reinvite.response?.status).toBe(201);
      expect(reinvite.data?.invitation.status).toBe('PENDING');
      expect(reinvite.data?.invitation.squadId).toBe(otherSquad.id);
    });

    it('refuses an account holder accepting it with SQUAD_OWNER_INVITATION_REVOKED and leaves the team inactive', async () => {
      const { inviteCode, inviteEmail, squadId } = await buildTeamLeftOwnerless();
      const invitee = await buildRegisteredUser({ email: inviteEmail, displayName: 'Late Invitee' });

      const accepted = await acceptTeamOwnerInvitation({
        throwOnError: false,
        client: invitee.client,
        body: { inviteCode },
      });

      expectFunctionalError(accepted, { status: 400, code: 'SQUAD_OWNER_INVITATION_REVOKED' });
      const squad = await getFunctionalPrisma().squad.findUniqueOrThrow({ where: { id: squadId } });
      expect(squad.status).toBe(SquadStatus.INACTIVE);
      const ownership = await getFunctionalPrisma().squadMembership.findFirst({
        where: { squadId, userId: invitee.userId },
      });
      expect(ownership).toBeNull();
    });

    it('refuses registering against it with SQUAD_OWNER_INVITATION_REVOKED, creates no account, and leaves the team inactive', async () => {
      const { inviteCode, inviteEmail, squadId } = await buildTeamLeftOwnerless();

      const registered = await registerWithTeamOwnerInvitation({
        throwOnError: false,
        client: getSdkClient(),
        body: {
          inviteCode,
          username: `late-${randomUUID().slice(0, 8)}`,
          password: 'Late-pass-1!',
          firstName: 'Late',
          lastName: 'Invitee',
        },
      });

      expectFunctionalError(registered, { status: 400, code: 'SQUAD_OWNER_INVITATION_REVOKED' });
      const squad = await getFunctionalPrisma().squad.findUniqueOrThrow({ where: { id: squadId } });
      expect(squad.status).toBe(SquadStatus.INACTIVE);
      const account = await getFunctionalPrisma().user.findFirst({ where: { email: inviteEmail } });
      expect(account).toBeNull();
    });
  });

  it('provisions default teams during league creation and invitation acceptance', async () => {
    const { league, commissioner } = await buildLeagueWithCommissioner({
      displayName: 'Squad Commissioner',
      leagueName: 'Functional Squad League',
    });
    const invitee = await buildRegisteredUser({
      displayName: 'Squad Invitee',
    });

    const inviteResponse = await generateInviteLink({
      client: commissioner.client,
      path: {
        id: league.id,
      },
      body: {
        maxUses: 1,
      },
    });

    expect(inviteResponse.data).toBeDefined();

    const acceptResponse = await acceptInvitation({
      client: invitee.client,
      body: {
        inviteCode: inviteResponse.data.invitation.inviteCode,
      },
    });

    expect(acceptResponse.data).toBeDefined();
    expect(acceptResponse.data.membership.leagueId).toBe(league.id);
    expect(acceptResponse.data.membership.userId).toBe(invitee.userId);

    const commissionerSquads = await listLeagueSquads({
      client: commissioner.client,
      path: {
        id: league.id,
      },
    });

    const commissionerTeam = commissionerSquads.data.squads.find(
      (squad) => squad.members.some((member) => member.userId === commissioner.userId),
    );

    expect(commissionerTeam).toBeDefined();
    expect(commissionerTeam?.leagueId).toBe(league.id);
    expect(commissionerTeam?.status).toBe(SquadStatus.ACTIVE);
    expect(commissionerTeam?.memberCount).toBe(1);

    const inviteeTeam = await getFunctionalPrisma().squad.findFirst({
      where: {
        leagueId: league.id,
        createdBy: invitee.userId,
        status: SquadStatus.ACTIVE,
      },
      include: {
        memberships: {
          where: {
            status: 'ACTIVE',
          },
        },
      },
    });

    expect(inviteeTeam).toBeDefined();
    expect(inviteeTeam?.leagueId).toBe(league.id);
    expect(inviteeTeam?.status).toBe(SquadStatus.ACTIVE);
    expect(inviteeTeam?.memberships).toHaveLength(1);

    const duplicateCreateResponse = await createLeagueSquad({
      throwOnError: false,
      client: commissioner.client,
      path: {
        id: league.id,
      },
      body: {
        name: 'Second Commissioner Team',
      },
    });

    expectFunctionalError(duplicateCreateResponse, {
      status: 409,
      code: 'SQUAD_MEMBERSHIP_CONFLICT',
    });
  });

  it('rejects a non-league member from creating a squad with 403 from the league gate', async () => {
    const { league, commissioner } = await buildLeagueWithCommissioner({
      displayName: 'Squad Commissioner',
      leagueName: 'Negative Squad League',
    });
    const outsider = await buildRegisteredUser({
      displayName: 'Squad Outsider',
    });

    const listResponse = await listLeagueSquads({
      client: commissioner.client,
      path: {
        id: league.id,
      },
    });

    expect(listResponse.data.squads).toHaveLength(1);

    const outsiderResponse = await createLeagueSquad({
      throwOnError: false,
      client: outsider.client,
      path: {
        id: league.id,
      },
      body: {
        name: 'Outsider Squad',
      },
    });

    expectFunctionalError(outsiderResponse, {
      status: 403,
      code: 'LEAGUE_MEMBERSHIP_REQUIRED',
    });
  });

  it('allows a root admin to list league teams without league membership and emits relationship truth', async () => {
    const { league } = await buildLeagueWithCommissioner({
      displayName: 'Root Team Commissioner',
      leagueName: 'Root Team League',
    });
    const rootAdmin = await buildRegisteredUser({
      displayName: 'Root Team Admin',
    });

    await getFunctionalPrisma().user.update({
      where: { id: rootAdmin.userId },
      data: { isRootAdmin: true },
    });

    const relogin = await loginUser({
      client: getSdkClient(),
      body: {
        identifier: rootAdmin.username,
        password: rootAdmin.password,
      },
    });

    const rootClient = createAuthenticatedClient(relogin.data.tokens.accessToken);
    const response = await listLeagueSquads({
      client: rootClient,
      path: {
        id: league.id,
      },
    });

    expect(response.data.squads).toHaveLength(1);
  });
});
