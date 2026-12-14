import {
  acceptInvitation,
  activateLeague,
  changeMemberRole,
  createLeague,
  deleteLeague,
  generateInviteLink,
  getInvitationPreview,
  getLeagueByCode,
  getLeague,
  getLeagueSquad,
  inactivateLeague,
  leaveLeague,
  listLeagueInvitations,
  listLeagueMembers,
  listLeagues,
  revokeInviteLink,
  sendLeagueInvitations,
  listLeagueSquads,
  updateLeagueCupSettings,
  updateLeagueDetails,
} from '@poolmaster/shared/generated/hey-api';
import { InvitationPreviewResponseSchema } from '@poolmaster/shared/dto';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { ContestType, TeamIconKey } from '@poolmaster/shared/domain';
import { ALL_CONTESTS_PROFILE, placesOf } from '../support/points-profiles';
import { randomUUID } from 'node:crypto';
import { buildRegisteredUser, promoteToRootAdmin, seedContestFixture } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
  getSdkClient,
} from './setup';

afterEach(async () => {
  await cleanupFunctionalData();
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

function buildCreateLeagueBody(name: string, description?: string) {
  return {
    name,
    leagueCode: `FUNC${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`,
    ...(description ? { description } : {}),
  };
}

describe('SDK Functional: Leagues', () => {
  it('creates, lists, and reads a league through the generated SDK', async () => {
    const commissioner = await buildRegisteredUser({
      displayName: 'League Commissioner',
    });

    const createResponse = await createLeague({
      client: commissioner.client,
      body: buildCreateLeagueBody('Functional League'),
    });

    expect(createResponse.data).toBeDefined();
    expect(createResponse.data?.league.id).toBeTruthy();
    expect(createResponse.data?.league.name).toBe('Functional League');
    expect(createResponse.data?.league.memberCount).toBe(1);

    const leagueId = createResponse.data?.league.id;
    expect(leagueId).toBeTruthy();

    // #215 — the 201 is a LeagueContextResponse, the same shape the two league reads return.
    // Creating a league also creates the creator's COMMISSIONER membership, so the client can
    // seed the new league's context cache from this response instead of reading it back. The
    // membership embeds the creator, because it is the viewer's own edge (A8).
    expect(createResponse.data?.membership).toBeDefined();
    expect(createResponse.data?.membership?.leagueId).toBe(leagueId);
    expect(createResponse.data?.membership?.userId).toBe(commissioner.userId);
    expect(createResponse.data?.membership?.role).toBe('COMMISSIONER');
    expect(createResponse.data?.membership?.status).toBe('ACTIVE');
    expect(createResponse.data?.membership?.user.id).toBe(commissioner.userId);
    // Creating the league gives the creator their default squad, so the 201 carries that edge
    // and its name, as the league reads do; it used to send null.
    expect(createResponse.data?.squadMembership?.userId).toBe(commissioner.userId);
    expect(createResponse.data?.squadMembership?.status).toBe('ACTIVE');
    expect(createResponse.data?.squadName).toBeTruthy();
    expect(createResponse.data?.activeTeamCount).toBe(1);

    const listResponse = await listLeagues({
      client: commissioner.client,
    });

    expect(listResponse.data).toBeDefined();
    const listedLeague = listResponse.data?.leagues.find((league) => league.id === leagueId);
    expect(listedLeague).toBeDefined();
    expect(listedLeague?.name).toBe('Functional League');
    // #202 step 3.4 — the league carries no viewer fields (A8). "Am I the commissioner of
    // this league" is answered by the viewer's memberships, delivered once beside the
    // leagues rather than as `memberType`/`leagueRelationship` repeated on every row.
    expect(listedLeague).not.toHaveProperty('memberType');
    expect(listedLeague).not.toHaveProperty('leagueRelationship');
    expect(listedLeague).not.toHaveProperty('isRootAdmin');
    const ownMembership = listResponse.data?.memberships.find(
      (membership) => membership.leagueId === leagueId,
    );
    expect(ownMembership?.role).toBe('COMMISSIONER');
    expect(ownMembership?.status).toBe('ACTIVE');
    // The edge embeds the member by id and name only, never their email (#2485).
    expect(Object.keys(ownMembership?.user ?? {}).sort()).toEqual(['id', 'name']);
    expect(ownMembership?.user.id).toBe(ownMembership?.userId);

    const detailResponse = await getLeague({
      client: commissioner.client,
      path: {
        id: leagueId as string,
      },
    });

    expect(detailResponse.data).toBeDefined();
    expect(detailResponse.data?.league.id).toBe(leagueId);
    expect(detailResponse.data?.league.name).toBe('Functional League');
    expect(detailResponse.data?.league.memberCount).toBe(1);

    const commissionerSquads = await listLeagueSquads({
      client: commissioner.client,
      path: {
        id: leagueId as string,
      },
    });

    expect(commissionerSquads.data?.squads).toHaveLength(1);
    expect(commissionerSquads.data?.squads[0]?.createdBy).toBe(commissioner.userId);
    expect(commissionerSquads.data?.squads[0]?.memberCount).toBe(1);
    expect(commissionerSquads.data?.squads[0]?.name).toBe(
      `${commissioner.firstName} ${commissioner.lastName}`,
    );
  });

  it('saves name, description and icon in one details request and rejects edits after inactivation', async () => {
    const commissioner = await buildRegisteredUser({
      displayName: 'League Editor',
    });

    const createResponse = await createLeague({
      client: commissioner.client,
      body: buildCreateLeagueBody('Editable Functional League', 'Initial description'),
    });

    const leagueId = createResponse.data?.league.id as string;

    const updateResponse = await updateLeagueDetails({
      client: commissioner.client,
      path: { id: leagueId },
      body: {
        name: 'Edited Functional League',
        description: 'Edited description',
        iconKey: 'SOCCER_BALL',
      },
    });

    expect(updateResponse.data?.league.name).toBe('Edited Functional League');
    expect(updateResponse.data?.league.description).toBe('Edited description');
    expect(updateResponse.data?.league.iconKey).toBe('SOCCER_BALL');
    expect(updateResponse.data?.league.leagueCode).toBe(createResponse.data?.league.leagueCode);

    const inactiveResponse = await inactivateLeague({
      client: commissioner.client,
      path: { id: leagueId },
    });

    expect(inactiveResponse.data?.league.isActive).toBe(false);

    const rejectedUpdate = await updateLeagueDetails({
      throwOnError: false,
      client: commissioner.client,
      path: { id: leagueId },
      body: {
        name: 'Should Not Save',
        description: 'Should not save',
        iconKey: 'TROPHY',
      },
    });

    expectFunctionalError(rejectedUpdate, {
      status: 400,
      code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE',
    });
  });

  it('answers a league settings save, a cup settings save, an inactivation and a reactivation with the league\'s real member and open contest counts, not zeros', async () => {
    const commissioner = await buildRegisteredUser({ displayName: 'Counts Commissioner' });
    const member = await buildRegisteredUser({ displayName: 'Counts Member' });
    const createResponse = await createLeague({
      client: commissioner.client,
      body: buildCreateLeagueBody('Counted Functional League'),
    });
    const leagueId = createResponse.data?.league.id as string;
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: leagueId }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: invite.data?.invitation.inviteCode as string } });
    await seedContestFixture(leagueId, { name: 'Counted Open Contest', contestType: ContestType.TIERED, status: 'OPEN' });
    const context = await getLeague({ client: commissioner.client, path: { id: leagueId } });
    const counts = {
      memberCount: context.data?.league.memberCount,
      activeContestCount: context.data?.league.activeContestCount,
    };
    expect(counts.memberCount).toBe(2);
    expect(counts.activeContestCount).toBe(1);

    const saved = await updateLeagueDetails({
      client: commissioner.client,
      path: { id: leagueId },
      body: { name: 'Counted League Renamed', description: 'Counted', iconKey: 'TROPHY' },
    });
    const cupSaved = await updateLeagueCupSettings({
      client: commissioner.client,
      path: { id: leagueId },
      body: { cupName: 'Counted Cup', platformPointsProfileId: null, customPoints: placesOf([10, 5]), platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id, hallOfLameVisible: true },
    });
    const inactivated = await inactivateLeague({ client: commissioner.client, path: { id: leagueId } });
    const reactivated = await activateLeague({ client: commissioner.client, path: { id: leagueId } });

    for (const response of [saved, cupSaved, inactivated, reactivated]) {
      expect(response.data?.league).toMatchObject(counts);
    }
  });

  it('lists a league\'s pending invites to its commissioner newest first with the newest usable join link named to share, until each is accepted or cancelled, and refuses to cancel one already accepted', async () => {
    const commissioner = await buildRegisteredUser({ displayName: 'Listing Commissioner' });
    const invitee = await buildRegisteredUser({ displayName: 'Accepting Invitee' });
    const createResponse = await createLeague({
      client: commissioner.client,
      body: buildCreateLeagueBody('Pending Invites League'),
    });
    const leagueId = createResponse.data?.league.id as string;
    const emailInvite = await sendLeagueInvitations({
      client: commissioner.client,
      path: { id: leagueId },
      body: { emails: [invitee.email, `cancelled-${randomUUID().slice(0, 8)}@functional.test`] },
    });
    const [acceptedInvite, cancelledInvite] = emailInvite.data?.sent ?? [];
    const linkInvite = await generateInviteLink({
      client: commissioner.client,
      path: { id: leagueId },
      body: {},
    });

    const before = await listLeagueInvitations({ throwOnError: false, client: commissioner.client, path: { id: leagueId } });
    expect(before.response?.status).toBe(200);
    const byId = (a: string, b: string) => a.localeCompare(b);
    expect(before.data?.invitations.map((invitation) => invitation.id).sort(byId)).toEqual(
      [acceptedInvite.id, cancelledInvite.id, linkInvite.data?.invitation.id as string].sort(byId),
    );
    // The list names the join link to share, so the Invite people card never picks one itself (#3140).
    expect(before.data?.joinLinkId).toBe(linkInvite.data?.invitation.id);

    await acceptInvitation({ client: invitee.client, body: { inviteCode: acceptedInvite.inviteCode } });
    const cancelled = await revokeInviteLink({
      throwOnError: false,
      client: commissioner.client,
      path: { id: leagueId, code: cancelledInvite.inviteCode },
    });
    expect(cancelled.response?.status).toBe(200);

    const after = await listLeagueInvitations({ client: commissioner.client, path: { id: leagueId } });
    expect(after.data?.invitations.map((invitation) => invitation.id)).toEqual([
      linkInvite.data?.invitation.id,
    ]);
    const newerLink = await generateInviteLink({ client: commissioner.client, path: { id: leagueId }, body: {} });
    const withNewer = await listLeagueInvitations({ client: commissioner.client, path: { id: leagueId } });
    expect(withNewer.data?.invitations.map((invitation) => invitation.id)).toEqual([newerLink.data?.invitation.id, linkInvite.data?.invitation.id]);
    expect(withNewer.data?.joinLinkId).toBe(newerLink.data?.invitation.id);
    const cancelledAccept = await acceptInvitation({
      throwOnError: false,
      client: invitee.client,
      body: { inviteCode: cancelledInvite.inviteCode },
    });
    expect(cancelledAccept.response?.status).toBe(400);

    // An accepted invite cannot be cancelled after the fact; it stays ACCEPTED.
    const lateCancel = await revokeInviteLink({
      throwOnError: false,
      client: commissioner.client,
      path: { id: leagueId, code: acceptedInvite.inviteCode },
    });
    expect(lateCancel.response?.status).toBe(409);
    expect(lateCancel.error?.error.code).toBe('LEAGUE_INVITATION_NOT_CANCELLABLE');
    const acceptedRow = await getFunctionalPrisma().leagueInvitation.findUniqueOrThrow({
      where: { id: acceptedInvite.id },
    });
    expect(acceptedRow.status).toBe('ACCEPTED');
  });

  it('refuses a plain member the pending invites list', async () => {
    const commissioner = await buildRegisteredUser({ displayName: 'Guarding Commissioner' });
    const member = await buildRegisteredUser({ displayName: 'Curious Member' });
    const createResponse = await createLeague({
      client: commissioner.client,
      body: buildCreateLeagueBody('Guarded Invites League'),
    });
    const leagueId = createResponse.data?.league.id as string;
    const link = await generateInviteLink({ client: commissioner.client, path: { id: leagueId }, body: {} });
    await acceptInvitation({ client: member.client, body: { inviteCode: link.data?.invitation.inviteCode as string } });

    const response = await listLeagueInvitations({ throwOnError: false, client: member.client, path: { id: leagueId } });

    expect(response.response?.status).toBe(403);
  });

  it('generates a commissioner invite link and accepts it for another authenticated user', async () => {
    const commissioner = await buildRegisteredUser({
      displayName: 'League Commissioner',
    });
    const invitee = await buildRegisteredUser({
      displayName: 'League Invitee',
    });

    const createResponse = await createLeague({
      client: commissioner.client,
      body: buildCreateLeagueBody('Invite Flow League'),
    });

    const leagueId = createResponse.data?.league.id;
    expect(leagueId).toBeTruthy();

    const invitationResponse = await generateInviteLink({
      client: commissioner.client,
      path: {
        id: leagueId as string,
      },
      body: {
        maxUses: 1,
        expiresInDays: 7,
      },
    });

    expect(invitationResponse.data).toBeDefined();
    expect(invitationResponse.data?.invitation.leagueId).toBe(leagueId);
    expect(invitationResponse.data?.invitation.inviteCode).toBeTruthy();
    expect(invitationResponse.data?.invitation.status).toBe('PENDING');
    expect(invitationResponse.data?.invitation.currentUses).toBe(0);
    expect(invitationResponse.data?.invitation.maxUses).toBe(1);
    expect(invitationResponse.data?.invitation.invitedBy).toBe(commissioner.userId);

    const acceptResponse = await acceptInvitation({
      client: invitee.client,
      body: {
        inviteCode: invitationResponse.data?.invitation.inviteCode as string,
      },
    });

    expect(acceptResponse.data).toBeDefined();
    expect(acceptResponse.data?.membership.leagueId).toBe(leagueId);
    expect(acceptResponse.data?.membership.userId).toBe(invitee.userId);
    expect(acceptResponse.data?.membership.role).toBe('MEMBER');
    expect(acceptResponse.data?.membership.status).toBe('ACTIVE');

    const inviteeLeagues = await listLeagues({
      client: invitee.client,
    });

    expect(inviteeLeagues.data).toBeDefined();
    const joinedLeague = inviteeLeagues.data?.leagues.find((league) => league.id === leagueId);
    expect(joinedLeague).toBeDefined();

    const inviteeDetail = await getLeague({
      client: invitee.client,
      path: {
        id: leagueId as string,
      },
    });

    expect(inviteeDetail.data).toBeDefined();
    expect(inviteeDetail.data?.league.id).toBe(leagueId);

    const inviteeTeam = await getFunctionalPrisma().squad.findFirst({
      where: {
        leagueId: leagueId as string,
        createdBy: invitee.userId,
        isActive: true,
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
    expect(inviteeTeam?.memberships).toHaveLength(1);
    expect(inviteeTeam?.name).toBe(
      `${invitee.firstName} ${invitee.lastName}`,
    );
  });

  it('joins with the chosen team name and icon in one request, and a name another team holds refuses the whole join with nothing written', async () => {
    const commissioner = await buildRegisteredUser({ displayName: 'Join Name Commissioner' });
    const invitee = await buildRegisteredUser({ displayName: 'Join Name Invitee' });
    const leagueId = (await createLeague({ client: commissioner.client, body: buildCreateLeagueBody('Join With Team League') })).data?.league.id as string;
    const link = await generateInviteLink({ client: commissioner.client, path: { id: leagueId }, body: { maxUses: 1, expiresInDays: 7 } });
    const inviteCode = link.data?.invitation.inviteCode as string;
    const commissionersTeam = await getFunctionalPrisma().squad.findFirstOrThrow({ where: { leagueId, createdBy: commissioner.userId } });

    const refused = await acceptInvitation({
      throwOnError: false,
      client: invitee.client,
      body: { inviteCode, teamName: commissionersTeam.name, teamIconKey: TeamIconKey.TURBO_TURTLE_MIDNIGHT },
    });

    expectFunctionalError(refused, { status: 400, code: 'SQUAD_NAME_TAKEN' });
    const prisma = getFunctionalPrisma();
    await expect(prisma.leagueMembership.count({ where: { leagueId, userId: invitee.userId } })).resolves.toBe(0);
    await expect(prisma.squad.count({ where: { leagueId, createdBy: invitee.userId } })).resolves.toBe(0);
    // The link's one use is still there to take: the refused join counted nothing.
    await expect(prisma.leagueInvitation.findUniqueOrThrow({ where: { inviteCode } })).resolves.toMatchObject({ currentUses: 0, status: 'PENDING' });

    const joined = await acceptInvitation({
      throwOnError: false,
      client: invitee.client,
      body: { inviteCode, teamName: '  Beer Bellies  ', teamIconKey: TeamIconKey.TURBO_TURTLE_MIDNIGHT },
    });

    expect(joined.response?.status).toBe(201);
    const team = await prisma.squad.findFirstOrThrow({ where: { leagueId, createdBy: invitee.userId, isActive: true } });
    expect(team).toMatchObject({ name: 'Beer Bellies', iconKey: TeamIconKey.TURBO_TURTLE_MIDNIGHT });
  });

  it('allows an unauthenticated user to preview a league invitation by invite code', async () => {
    const commissioner = await buildRegisteredUser({
      displayName: 'League Commissioner',
    });

    const createResponse = await createLeague({
      client: commissioner.client,
      body: buildCreateLeagueBody('Public Invite Preview League'),
    });

    const leagueId = createResponse.data?.league.id;
    const leagueCode = createResponse.data?.league.leagueCode;
    expect(leagueId).toBeTruthy();
    expect(leagueCode).toBeTruthy();

    const invitationResponse = await generateInviteLink({
      client: commissioner.client,
      path: {
        id: leagueId as string,
      },
      body: {
        maxUses: 1,
        expiresInDays: 7,
      },
    });

    const inviteCode = invitationResponse.data?.invitation.inviteCode;
    expect(inviteCode).toBeTruthy();

    const previewResponse = await getInvitationPreview({
      client: getSdkClient(),
      path: {
        inviteCode: inviteCode as string,
      },
    });

    expectMatchesSchema(InvitationPreviewResponseSchema, previewResponse.data);
    expect(previewResponse.data?.invitation.inviteCode).toBe(inviteCode);
    expect(previewResponse.data?.invitation.status).toBe('PENDING');
    expect(previewResponse.data?.invitation.league.id).toBe(leagueId);
    expect(previewResponse.data?.invitation.league.leagueCode).toBe(leagueCode);
    expect(previewResponse.data?.invitation.league.name).toBe('Public Invite Preview League');
  });

  it('rejects a non-commissioner from generating invite links', async () => {
    const commissioner = await buildRegisteredUser({
      displayName: 'League Commissioner',
    });
    const member = await buildRegisteredUser({
      displayName: 'League Member',
    });

    const createResponse = await createLeague({
      client: commissioner.client,
      body: buildCreateLeagueBody('Negative Invite League'),
    });

    const leagueId = createResponse.data?.league.id;
    expect(leagueId).toBeTruthy();

    const invitationResponse = await generateInviteLink({
      client: commissioner.client,
      path: {
        id: leagueId as string,
      },
      body: {
        maxUses: 1,
      },
    });

    expect(invitationResponse.data?.invitation.inviteCode).toBeTruthy();

    const acceptResponse = await acceptInvitation({
      client: member.client,
      body: {
        inviteCode: invitationResponse.data?.invitation.inviteCode as string,
      },
    });

    expect(acceptResponse.data).toBeDefined();

    const forbiddenResponse = await generateInviteLink({
      throwOnError: false,
      client: member.client,
      path: {
        id: leagueId as string,
      },
      body: {
        maxUses: 1,
      },
    });

    expectFunctionalError(forbiddenResponse, {
      status: 403,
      code: 'LEAGUE_PERMISSION_DENIED',
    });
  });

  it('rejects reusing an already accepted invite link with a stable invitation error code', async () => {
    const commissioner = await buildRegisteredUser({
      displayName: 'League Commissioner',
    });
    const firstInvitee = await buildRegisteredUser({
      displayName: 'First Invitee',
    });
    const secondInvitee = await buildRegisteredUser({
      displayName: 'Second Invitee',
    });

    const createResponse = await createLeague({
      client: commissioner.client,
      body: buildCreateLeagueBody('Exhausted Invite League'),
    });

    const leagueId = createResponse.data?.league.id;
    expect(leagueId).toBeTruthy();

    const invitationResponse = await generateInviteLink({
      client: commissioner.client,
      path: {
        id: leagueId as string,
      },
      body: {
        maxUses: 1,
      },
    });

    const inviteCode = invitationResponse.data?.invitation.inviteCode;
    expect(inviteCode).toBeTruthy();

    const firstAcceptResponse = await acceptInvitation({
      client: firstInvitee.client,
      body: {
        inviteCode: inviteCode as string,
      },
    });

    expect(firstAcceptResponse.data?.membership.leagueId).toBe(leagueId);

    const secondAcceptResponse = await acceptInvitation({
      throwOnError: false,
      client: secondInvitee.client,
      body: {
        inviteCode: inviteCode as string,
      },
    });

    expectFunctionalError(secondAcceptResponse, {
      status: 400,
      code: 'LEAGUE_INVITATION_ALREADY_ACCEPTED',
    });
  });

  it('manages invite-link and member lifecycle through the generated SDK', async () => {
    const commissioner = await buildRegisteredUser({
      displayName: 'Lifecycle Commissioner',
    });
    const member = await buildRegisteredUser({
      displayName: 'Lifecycle Member',
    });

    const createResponse = await createLeague({
      client: commissioner.client,
      body: buildCreateLeagueBody('League Lifecycle Flow'),
    });

    const leagueId = createResponse.data?.league.id;
    expect(leagueId).toBeTruthy();
    expect(createResponse.data?.league.isActive).toBe(true);

    const invitationResponse = await generateInviteLink({
      client: commissioner.client,
      path: {
        id: leagueId as string,
      },
      body: {
        maxUses: 1,
      },
    });

    const inviteCode = invitationResponse.data?.invitation.inviteCode;
    expect(inviteCode).toBeTruthy();

    const firstAcceptResponse = await acceptInvitation({
      client: member.client,
      body: {
        inviteCode: inviteCode as string,
      },
    });

    expect(firstAcceptResponse.data?.membership.role).toBe('MEMBER');
    expect(firstAcceptResponse.data?.membership.status).toBe('ACTIVE');

    const membersResponse = await listLeagueMembers({
      client: commissioner.client,
      path: {
        id: leagueId as string,
      },
    });

    expect(membersResponse.data).toBeDefined();
    expect(membersResponse.data?.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: commissioner.userId,
          role: 'COMMISSIONER',
        }),
        expect.objectContaining({
          userId: member.userId,
          role: 'MEMBER',
        }),
      ]),
    );

    const promoteResponse = await changeMemberRole({
      client: commissioner.client,
      path: {
        id: leagueId as string,
        userId: member.userId,
      },
      body: {
        role: 'COMMISSIONER',
      },
    });

    expect(promoteResponse.data).toBeDefined();
    expect(promoteResponse.data?.membership.role).toBe('COMMISSIONER');
    expect(promoteResponse.data?.membership.status).toBe('ACTIVE');

    const firstLeave = await leaveLeague({
      client: member.client,
      path: { id: leagueId as string },
    });

    expect(firstLeave.data).toEqual({ success: true });

    const secondInviteResponse = await generateInviteLink({
      client: commissioner.client,
      path: {
        id: leagueId as string,
      },
      body: {
        maxUses: 1,
      },
    });

    const reactivatedMembership = await acceptInvitation({
      client: member.client,
      body: {
        inviteCode: secondInviteResponse.data?.invitation.inviteCode as string,
      },
    });

    expect(reactivatedMembership.data).toBeDefined();
    expect(reactivatedMembership.data?.membership.userId).toBe(member.userId);
    expect(reactivatedMembership.data?.membership.status).toBe('ACTIVE');

    const leaveResponse = await leaveLeague({
      client: member.client,
      path: {
        id: leagueId as string,
      },
    });

    expect(leaveResponse.data).toEqual({ success: true });

    const inactiveTeam = await getFunctionalPrisma().squad.findFirst({
      where: {
        leagueId: leagueId as string,
        createdBy: member.userId,
      },
    });

    expect(inactiveTeam?.isActive).toBe(false);

    const secondLeaveResponse = await leaveLeague({
      throwOnError: false,
      client: member.client,
      path: {
        id: leagueId as string,
      },
    });

    // A former member is no member: the route's LEAGUE_MEMBER access refuses them (#2825, #3161).
    expectFunctionalError(secondLeaveResponse, {
      status: 403,
      code: 'LEAGUE_MEMBERSHIP_INACTIVE',
    });
  });

  it('blocks the last commissioner from stepping down or leaving until another commissioner exists', async () => {
    const commissioner = await buildRegisteredUser({
      displayName: 'Guarded Commissioner',
    });
    const member = await buildRegisteredUser({
      displayName: 'Future Commissioner',
    });

    const createResponse = await createLeague({
      client: commissioner.client,
      body: buildCreateLeagueBody('Last Commissioner Guard'),
    });

    const leagueId = createResponse.data?.league.id;
    expect(leagueId).toBeTruthy();

    const invitationResponse = await generateInviteLink({
      client: commissioner.client,
      path: {
        id: leagueId as string,
      },
      body: {
        maxUses: 1,
      },
    });

    const acceptResponse = await acceptInvitation({
      client: member.client,
      body: {
        inviteCode: invitationResponse.data?.invitation.inviteCode as string,
      },
    });

    expect(acceptResponse.data?.membership.role).toBe('MEMBER');

    const demoteSelfResponse = await changeMemberRole({
      throwOnError: false,
      client: commissioner.client,
      path: {
        id: leagueId as string,
        userId: commissioner.userId,
      },
      body: {
        role: 'MEMBER',
      },
    });

    expectFunctionalError(demoteSelfResponse, {
      status: 400,
      code: 'LEAGUE_LAST_COMMISSIONER_REQUIRED',
    });

    const leaveAsLastCommissionerResponse = await leaveLeague({
      throwOnError: false,
      client: commissioner.client,
      path: {
        id: leagueId as string,
      },
    });

    expectFunctionalError(leaveAsLastCommissionerResponse, {
      status: 400,
      code: 'LEAGUE_LAST_COMMISSIONER_REQUIRED',
    });

    const promoteResponse = await changeMemberRole({
      client: commissioner.client,
      path: {
        id: leagueId as string,
        userId: member.userId,
      },
      body: {
        role: 'COMMISSIONER',
      },
    });

    expect(promoteResponse.data?.membership.role).toBe('COMMISSIONER');

    const leaveAfterHandoffResponse = await leaveLeague({
      client: commissioner.client,
      path: {
        id: leagueId as string,
      },
    });

    expect(leaveAfterHandoffResponse.data).toEqual({ success: true });
  });

  // #1438 — the API keeps a caller's ACTIVE league membership for 30 seconds, but never "not a
  // member": a user turned away who then joins must get in on the very next request, or they
  // would think the join failed and keep retrying. A removal or role change this API makes takes
  // effect on the next request too. This lane runs the cache at its production TTL.
  it('lets a user turned away from a league in on the very next request after they join, and turns them away again at once when removed', async () => {
    const commissioner = await buildRegisteredUser({ displayName: 'Cache Commissioner' });
    const joiner = await buildRegisteredUser({ displayName: 'Cache Joiner' });
    const createResponse = await createLeague({
      client: commissioner.client,
      body: buildCreateLeagueBody('Membership Cache League'),
    });
    const leagueId = createResponse.data?.league.id as string;
    expect(leagueId).toBeTruthy();

    const refused = await listLeagueMembers({ throwOnError: false, client: joiner.client, path: { id: leagueId } });
    expectFunctionalError(refused, { status: 403, code: 'LEAGUE_MEMBERSHIP_REQUIRED' });

    const invitation = await generateInviteLink({ client: commissioner.client, path: { id: leagueId }, body: { maxUses: 1 } });
    const accepted = await acceptInvitation({
      client: joiner.client,
      body: { inviteCode: invitation.data?.invitation.inviteCode as string },
    });
    expect(accepted.data?.membership.userId).toBe(joiner.userId);

    const admitted = await listLeagueMembers({ client: joiner.client, path: { id: leagueId } });
    expect(admitted.data?.members.map((m) => m.userId)).toContain(joiner.userId);

    const promoted = await changeMemberRole({
      client: commissioner.client,
      path: { id: leagueId, userId: joiner.userId },
      body: { role: 'COMMISSIONER' },
    });
    expect(promoted.data?.membership.role).toBe('COMMISSIONER');
    const asCommissioner = await generateInviteLink({ client: joiner.client, path: { id: leagueId }, body: { maxUses: 1 } });
    expect(asCommissioner.data?.invitation.inviteCode).toBeTruthy();

    const demoted = await changeMemberRole({
      client: commissioner.client,
      path: { id: leagueId, userId: joiner.userId },
      body: { role: 'MEMBER' },
    });
    expect(demoted.data?.membership.role).toBe('MEMBER');
    const left = await leaveLeague({ client: joiner.client, path: { id: leagueId } });
    expect(left.data).toEqual({ success: true });

    const afterRemoval = await listLeagueMembers({ throwOnError: false, client: joiner.client, path: { id: leagueId } });
    expect(afterRemoval.error).toBeDefined();
    expect(afterRemoval.response?.status).toBe(403);
  });

  it('rejects non-commissioners from member management routes with stable league permission codes', async () => {
    const commissioner = await buildRegisteredUser({
      displayName: 'Management Commissioner',
    });
    const member = await buildRegisteredUser({
      displayName: 'Managed Member',
    });
    const outsider = await buildRegisteredUser({
      displayName: 'Management Outsider',
    });

    const createResponse = await createLeague({
      client: commissioner.client,
      body: buildCreateLeagueBody('League Management Negative Flow'),
    });

    const leagueId = createResponse.data?.league.id;
    expect(leagueId).toBeTruthy();

    const invitationResponse = await generateInviteLink({
      client: commissioner.client,
      path: {
        id: leagueId as string,
      },
      body: {
        maxUses: 1,
      },
    });

    const inviteCode = invitationResponse.data?.invitation.inviteCode;
    expect(inviteCode).toBeTruthy();

    const acceptResponse = await acceptInvitation({
      client: member.client,
      body: {
        inviteCode: inviteCode as string,
      },
    });

    expect(acceptResponse.data?.membership.userId).toBe(member.userId);

    const outsiderMembersResponse = await listLeagueMembers({
      throwOnError: false,
      client: outsider.client,
      path: {
        id: leagueId as string,
      },
    });

    expectFunctionalError(outsiderMembersResponse, {
      status: 403,
      code: 'LEAGUE_MEMBERSHIP_REQUIRED',
    });

    const memberRoleResponse = await changeMemberRole({
      throwOnError: false,
      client: member.client,
      path: {
        id: leagueId as string,
        userId: member.userId,
      },
      body: {
        role: 'COMMISSIONER',
      },
    });

    expectFunctionalError(memberRoleResponse, {
      status: 403,
      code: 'LEAGUE_PERMISSION_DENIED',
    });
  });

  it('requires inactive-first league delete with exact leagueCode confirmation and preserves user accounts', async () => {
    const commissioner = await buildRegisteredUser({
      displayName: 'Lifecycle Commissioner',
    });
    const member = await buildRegisteredUser({
      displayName: 'Lifecycle Member',
    });

    const createResponse = await createLeague({
      client: commissioner.client,
      body: buildCreateLeagueBody('Lifecycle League'),
    });

    const leagueId = createResponse.data?.league.id as string;
    const leagueCode = createResponse.data?.league.leagueCode as string;

    const invitationResponse = await generateInviteLink({
      client: commissioner.client,
      path: { id: leagueId },
      body: { maxUses: 1 },
    });

    await acceptInvitation({
      client: member.client,
      body: {
        inviteCode: invitationResponse.data?.invitation.inviteCode as string,
      },
    });

    const activeDeleteResponse = await deleteLeague({
      throwOnError: false,
      client: commissioner.client,
      path: { id: leagueId },
      body: { leagueCode },
    });

    expectFunctionalError(activeDeleteResponse, {
      status: 400,
      code: 'LEAGUE_DELETE_REQUIRES_INACTIVE',
    });

    const inactivateResponse = await inactivateLeague({
      client: commissioner.client,
      path: { id: leagueId },
    });

    expect(inactivateResponse.data?.league.isActive).toBe(false);

    const activateResponse = await activateLeague({
      client: commissioner.client,
      path: { id: leagueId },
    });

    expect(activateResponse.data?.league.isActive).toBe(true);

    const reinactivateResponse = await inactivateLeague({
      client: commissioner.client,
      path: { id: leagueId },
    });

    expect(reinactivateResponse.data?.league.isActive).toBe(false);

    const wrongCodeDeleteResponse = await deleteLeague({
      throwOnError: false,
      client: commissioner.client,
      path: { id: leagueId },
      body: { leagueCode: `${leagueCode}X` },
    });

    expectFunctionalError(wrongCodeDeleteResponse, {
      status: 400,
      code: 'LEAGUE_DELETE_CONFIRMATION_MISMATCH',
    });

    const deleteResponse = await deleteLeague({
      client: commissioner.client,
      path: { id: leagueId },
      body: { leagueCode },
    });

    expect(deleteResponse.data).toEqual({ success: true });

    const commissionerLeagues = await listLeagues({
      client: commissioner.client,
    });
    expect(commissionerLeagues.data?.leagues).toEqual([]);

    const memberLeagues = await listLeagues({
      client: member.client,
    });
    expect(memberLeagues.data?.leagues).toEqual([]);

    const deletedLeagueResponse = await getLeague({
      throwOnError: false,
      client: commissioner.client,
      path: { id: leagueId },
    });

    expectFunctionalError(deletedLeagueResponse, {
      status: 404,
      code: 'LEAGUE_NOT_FOUND',
    });
  });

  it('reads league detail by code for active members and rejects outsiders', async () => {
    const commissioner = await buildRegisteredUser({
      displayName: 'League By Code Commissioner',
    });
    const member = await buildRegisteredUser({
      displayName: 'League By Code Member',
    });
    const outsider = await buildRegisteredUser({
      displayName: 'League By Code Outsider',
    });

    const createResponse = await createLeague({
      client: commissioner.client,
      body: buildCreateLeagueBody('League By Code Flow'),
    });

    const leagueId = createResponse.data?.league.id as string;
    const leagueCode = createResponse.data?.league.leagueCode as string;

    const invitationResponse = await generateInviteLink({
      client: commissioner.client,
      path: { id: leagueId },
      body: { maxUses: 1 },
    });

    await acceptInvitation({
      client: member.client,
      body: {
        inviteCode: invitationResponse.data?.invitation.inviteCode as string,
      },
    });

    const memberLeagueResponse = await getLeagueByCode({
      client: member.client,
      path: { leagueCode },
    });

    expect(memberLeagueResponse.data?.league.id).toBe(leagueId);
    expect(memberLeagueResponse.data?.league.leagueCode).toBe(leagueCode);
    // #202 step 3.4 — this is THE league-context call (A8). It carries the viewer's own
    // membership edges, and it is the only response that carries any viewer context: the
    // client fetches it once on league selection and holds it for the session.
    expect(memberLeagueResponse.data?.membership?.userId).toBe(member.userId);
    expect(memberLeagueResponse.data?.membership?.role).toBe('MEMBER');
    expect(memberLeagueResponse.data?.membership?.user.id).toBe(member.userId);
    // Accepting an invitation puts the member in a squad, so their squad edge is here too —
    // which is what replaced scanning every squad in the league for a per-row `owner` flag.
    expect(memberLeagueResponse.data?.squadMembership?.userId).toBe(member.userId);
    expect(memberLeagueResponse.data?.league).not.toHaveProperty('leagueRelationship');
    // #1165 — it names that squad and counts the league's active teams (the commissioner's
    // and the member's), so the league menu and Manage contests read no team list.
    const memberSquad = await getLeagueSquad({
      client: member.client,
      path: { id: leagueId, squadId: memberLeagueResponse.data?.squadMembership?.squadId as string },
    });
    expect(memberLeagueResponse.data?.squadName).toBe(memberSquad.data?.squad.name);
    expect(memberLeagueResponse.data?.activeTeamCount).toBe(2);
    expect(memberSquad.data?.squad.members.map((owner) => owner.userId)).toEqual([member.userId]);

    const outsiderLeagueResponse = await getLeagueByCode({
      throwOnError: false,
      client: outsider.client,
      path: { leagueCode },
    });

    expectFunctionalError(outsiderLeagueResponse, {
      status: 403,
      code: 'LEAGUE_MEMBERSHIP_REQUIRED',
    });

    const outsiderLeagueByIdResponse = await getLeague({
      throwOnError: false,
      client: outsider.client,
      path: { id: leagueId },
    });

    expectFunctionalError(outsiderLeagueByIdResponse, {
      status: 403,
      code: 'LEAGUE_MEMBERSHIP_REQUIRED',
    });
  });

  it('tells a removed member their membership is inactive on both league reads, and gives a removed root admin the league with no membership edge', async () => {
    const commissioner = await buildRegisteredUser({ displayName: 'Removing Commissioner' });
    const removed = await buildRegisteredUser({ displayName: 'Removed Member' });
    const removedAdmin = await buildRegisteredUser({ displayName: 'Removed Admin' });
    await promoteToRootAdmin(removedAdmin);
    const createResponse = await createLeague({
      client: commissioner.client,
      body: buildCreateLeagueBody('Removed Members League'),
    });
    const leagueId = createResponse.data?.league.id as string;
    const leagueCode = createResponse.data?.league.leagueCode as string;
    for (const user of [removed, removedAdmin]) {
      const invite = await generateInviteLink({ client: commissioner.client, path: { id: leagueId }, body: { maxUses: 1 } });
      await acceptInvitation({ client: user.client, body: { inviteCode: invite.data?.invitation.inviteCode as string } });
      await leaveLeague({ client: user.client, path: { id: leagueId } });
    }

    expectFunctionalError(await getLeagueByCode({ throwOnError: false, client: removed.client, path: { leagueCode } }), {
      status: 403,
      code: 'LEAGUE_MEMBERSHIP_INACTIVE',
    });
    expectFunctionalError(await getLeague({ throwOnError: false, client: removed.client, path: { id: leagueId } }), {
      status: 403,
      code: 'LEAGUE_MEMBERSHIP_INACTIVE',
    });

    const adminView = await getLeagueByCode({ throwOnError: false, client: removedAdmin.client, path: { leagueCode } });
    expect(adminView.response?.status).toBe(200);
    expect(adminView.data?.league.id).toBe(leagueId);
    expect(adminView.data?.membership).toBeNull();
    expect(adminView.data?.league.memberCount).toBe(1);
  });
});
