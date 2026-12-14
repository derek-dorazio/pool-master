import {
  acceptInvitation,
  acceptTeamOwnerInvitation,
  activateLeague,
  addSquadOwner,
  changeMemberRole,
  createLeague,
  createSquadOwnerInvitation,
  enterContest,
  generateInviteLink,
  inactivateLeague,
  inactivateLeagueSquad,
  leaveLeague,
  registerUser,
  registerWithTeamOwnerInvitation,
  removeSquadOwner,
  replaceSquadOwner,
  revokeInviteLink,
  revokeSquadOwnerInvitation,
  sendLeagueInvitations,
  updateLeagueSquad,
} from '@poolmaster/shared/generated/hey-api';
import { SquadMembershipResponseSchema, TeamOwnerInvitationResponseSchema } from '@poolmaster/shared/dto';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { ContestType } from '@poolmaster/shared/domain';
import { randomUUID } from 'node:crypto';
import { buildLeagueWithCommissioner, buildRegisteredUser, seedContestFixture, type RegisteredUserContext } from './builders';
import { cleanupFunctionalData, createFunctionalEmail, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma, getSdkClient } from './setup';

// The league, team and invitation refusals no API test asserted (#2687): each request is refused
// with its own code, and nothing is written. Every test names the rule it proves.

afterEach(async () => {
  await cleanupFunctionalData();
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

/** A league, its commissioner, and a member who joined by an invite link, each with their own team. */
async function leagueWithMember() {
  const { league, commissioner } = await buildLeagueWithCommissioner({ leagueName: `Refusals ${randomUUID().slice(0, 6)}` });
  const member = await buildRegisteredUser({ displayName: 'Refusal Member' });
  await join(commissioner, league.id, member);
  const teamOf = async (user: RegisteredUserContext) => (await getFunctionalPrisma().squadMembership.findFirstOrThrow({ where: { leagueId: league.id, userId: user.userId } })).squadId;
  return { league, commissioner, member, commissionerTeamId: await teamOf(commissioner), memberTeamId: await teamOf(member) };
}

/** `user` joins the league by a fresh invite link. */
async function join(commissioner: RegisteredUserContext, leagueId: string, user: RegisteredUserContext): Promise<void> {
  const link = await generateInviteLink({ client: commissioner.client, path: { id: leagueId }, body: {} });
  const accepted = await acceptInvitation({ throwOnError: false, client: user.client, body: { inviteCode: link.data?.invitation.inviteCode as string } });
  expect(accepted.response?.status).toBeLessThan(300);
}


describe('League invitation refusals (#2687)', () => {
  it('refuses a cancelled invite link with 400 LEAGUE_INVITATION_REVOKED and adds no member', async () => {
    const { league, commissioner } = await buildLeagueWithCommissioner();
    const joiner = await buildRegisteredUser();
    const link = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: {} });
    const code = link.data?.invitation.inviteCode as string;
    await revokeInviteLink({ client: commissioner.client, path: { id: league.id, code } });

    const accepted = await acceptInvitation({ throwOnError: false, client: joiner.client, body: { inviteCode: code } });

    expectFunctionalError(accepted, { status: 400, code: 'LEAGUE_INVITATION_REVOKED' });
    expect(await getFunctionalPrisma().leagueMembership.count({ where: { leagueId: league.id, userId: joiner.userId } })).toBe(0);
  });

  it('refuses an emailed invitation accepted by another account with 400 LEAGUE_INVITATION_EMAIL_MISMATCH', async () => {
    const { league, commissioner } = await buildLeagueWithCommissioner();
    const someoneElse = await buildRegisteredUser();
    const sent = await sendLeagueInvitations({ client: commissioner.client, path: { id: league.id }, body: { emails: [createFunctionalEmail('invitee')] } });

    const accepted = await acceptInvitation({ throwOnError: false, client: someoneElse.client, body: { inviteCode: sent.data?.sent[0]?.inviteCode as string } });

    expectFunctionalError(accepted, { status: 400, code: 'LEAGUE_INVITATION_EMAIL_MISMATCH' });
    expect(await getFunctionalPrisma().leagueMembership.count({ where: { leagueId: league.id, userId: someoneElse.userId } })).toBe(0);
  });

  it('refuses a current member accepting a second invite link with 400 LEAGUE_ALREADY_MEMBER', async () => {
    const { league, commissioner, member } = await leagueWithMember();
    const link = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: {} });

    const accepted = await acceptInvitation({ throwOnError: false, client: member.client, body: { inviteCode: link.data?.invitation.inviteCode as string } });

    expectFunctionalError(accepted, { status: 400, code: 'LEAGUE_ALREADY_MEMBER' });
  });

  it('refuses an invite link to an inactive league with 400 LEAGUE_INACTIVE, and an owner invitation there too', async () => {
    const { league, commissioner, commissionerTeamId } = await leagueWithMember();
    const joiner = await buildRegisteredUser();
    const link = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: {} });
    await inactivateLeague({ client: commissioner.client, path: { id: league.id } });

    const accepted = await acceptInvitation({ throwOnError: false, client: joiner.client, body: { inviteCode: link.data?.invitation.inviteCode as string } });
    const ownerInvite = await createSquadOwnerInvitation({ throwOnError: false, client: commissioner.client, path: { id: league.id, squadId: commissionerTeamId }, body: { email: createFunctionalEmail('inactive') } });

    expectFunctionalError(accepted, { status: 400, code: 'LEAGUE_INACTIVE' });
    expectFunctionalError(ownerInvite, { status: 400, code: 'LEAGUE_INACTIVE' });
  });
});

describe('League lifecycle and code refusals (#2687)', () => {
  it('refuses inactivating an inactive league with LEAGUE_ALREADY_INACTIVE and activating an active one with LEAGUE_ALREADY_ACTIVE', async () => {
    const { league, commissioner } = await buildLeagueWithCommissioner();

    const activeAgain = await activateLeague({ throwOnError: false, client: commissioner.client, path: { id: league.id } });
    await inactivateLeague({ client: commissioner.client, path: { id: league.id } });
    const inactiveAgain = await inactivateLeague({ throwOnError: false, client: commissioner.client, path: { id: league.id } });

    expectFunctionalError(activeAgain, { status: 400, code: 'LEAGUE_ALREADY_ACTIVE' });
    expectFunctionalError(inactiveAgain, { status: 400, code: 'LEAGUE_ALREADY_INACTIVE' });
  });

  it('refuses a league code that is an email role address with LEAGUE_CODE_RESERVED, and one already taken with LEAGUE_CODE_CONFLICT', async () => {
    const { league } = await buildLeagueWithCommissioner();
    const founder = await buildRegisteredUser();

    const reserved = await createLeague({ throwOnError: false, client: founder.client, body: { name: 'Reserved Code League', leagueCode: 'POSTMASTER' } });
    const taken = await createLeague({ throwOnError: false, client: founder.client, body: { name: 'Taken Code League', leagueCode: league.leagueCode } });

    expectFunctionalError(reserved, { status: 400, code: 'LEAGUE_CODE_RESERVED' });
    expectFunctionalError(taken, { status: 409, code: 'LEAGUE_CODE_CONFLICT' });
    expect(await getFunctionalPrisma().league.count({ where: { name: { in: ['Reserved Code League', 'Taken Code League'] }, memberships: { some: { userId: founder.userId } } } })).toBe(0);
  });

  it('refuses a role change for someone who never joined with 404 LEAGUE_MEMBER_NOT_FOUND, and for a member who left with LEAGUE_MEMBER_INACTIVE', async () => {
    const { league, commissioner, member } = await leagueWithMember();
    const stranger = await buildRegisteredUser();
    await leaveLeague({ client: member.client, path: { id: league.id } });

    const strangerRole = await changeMemberRole({ throwOnError: false, client: commissioner.client, path: { id: league.id, userId: stranger.userId }, body: { role: 'COMMISSIONER' } });
    const leftRole = await changeMemberRole({ throwOnError: false, client: commissioner.client, path: { id: league.id, userId: member.userId }, body: { role: 'COMMISSIONER' } });

    expectFunctionalError(strangerRole, { status: 404, code: 'LEAGUE_MEMBER_NOT_FOUND' });
    expectFunctionalError(leftRole, { status: 400, code: 'LEAGUE_MEMBER_INACTIVE' });
  });

  it('refuses a change to the role a member already has with LEAGUE_MEMBER_ROLE_UNCHANGED, as the owner row offers none', async () => {
    const { league, commissioner, member } = await leagueWithMember();

    const sameRole = await changeMemberRole({ throwOnError: false, client: commissioner.client, path: { id: league.id, userId: member.userId }, body: { role: 'MEMBER' } });

    expectFunctionalError(sameRole, { status: 400, code: 'LEAGUE_MEMBER_ROLE_UNCHANGED' });
  });
});

describe('Team refusals and owner routes (#2687)', () => {
  it('refuses a team name of only spaces with SQUAD_NAME_REQUIRED and another team\'s name with SQUAD_NAME_TAKEN, keeping the name', async () => {
    const { league, member, commissionerTeamId, memberTeamId } = await leagueWithMember();
    const before = await getFunctionalPrisma().squad.findUniqueOrThrow({ where: { id: memberTeamId } });
    const commissionerTeam = await getFunctionalPrisma().squad.findUniqueOrThrow({ where: { id: commissionerTeamId } });

    const blank = await updateLeagueSquad({ throwOnError: false, client: member.client, path: { id: league.id, squadId: memberTeamId }, body: { name: '   ' } });
    const taken = await updateLeagueSquad({ throwOnError: false, client: member.client, path: { id: league.id, squadId: memberTeamId }, body: { name: commissionerTeam.name } });

    expectFunctionalError(blank, { status: 400, code: 'SQUAD_NAME_REQUIRED' });
    expectFunctionalError(taken, { status: 400, code: 'SQUAD_NAME_TAKEN' });
    expect((await getFunctionalPrisma().squad.findUniqueOrThrow({ where: { id: memberTeamId } })).name).toBe(before.name);
  });

  it('refuses another team\'s name written in another case with SQUAD_NAME_TAKEN, and lets a team change only the case of its own name', async () => {
    const { league, member, commissionerTeamId, memberTeamId } = await leagueWithMember();
    const commissionerTeam = await getFunctionalPrisma().squad.findUniqueOrThrow({ where: { id: commissionerTeamId } });
    const own = await getFunctionalPrisma().squad.findUniqueOrThrow({ where: { id: memberTeamId } });

    const otherCase = await updateLeagueSquad({ throwOnError: false, client: member.client, path: { id: league.id, squadId: memberTeamId }, body: { name: commissionerTeam.name.toUpperCase() } });
    const ownCase = await updateLeagueSquad({ client: member.client, path: { id: league.id, squadId: memberTeamId }, body: { name: own.name.toLowerCase() } });

    expectFunctionalError(otherCase, { status: 400, code: 'SQUAD_NAME_TAKEN' });
    expect(ownCase.data?.squad.name).toBe(own.name.toLowerCase());
  });

  it('adds back a team\'s own active owner as a no-op, refuses adding another team\'s owner, removes a co-owner, and refuses removing the last owner with SQUAD_OWNER_REMOVE_REQUIRES_MULTIPLE_OWNERS', async () => {
    const { league, commissioner, member, memberTeamId } = await leagueWithMember();
    const coOwner = await buildRegisteredUser();
    const invited = await createSquadOwnerInvitation({ client: member.client, path: { id: league.id, squadId: memberTeamId }, body: { email: coOwner.email } });
    expectMatchesSchema(TeamOwnerInvitationResponseSchema, invited.data);
    expect(invited.data?.invitation.status).toBe('ACCEPTED');

    const again = await addSquadOwner({ throwOnError: false, client: member.client, path: { id: league.id, squadId: memberTeamId }, body: { userId: coOwner.userId } });
    const other = await addSquadOwner({ throwOnError: false, client: member.client, path: { id: league.id, squadId: memberTeamId }, body: { userId: commissioner.userId } });
    const removed = await removeSquadOwner({ throwOnError: false, client: member.client, path: { id: league.id, squadId: memberTeamId, userId: coOwner.userId } });
    const last = await removeSquadOwner({ throwOnError: false, client: commissioner.client, path: { id: league.id, squadId: memberTeamId, userId: member.userId } });

    expect(again.response?.status).toBeLessThan(300);
    expect(expectMatchesSchema(SquadMembershipResponseSchema, again.data).membership.status).toBe('ACTIVE');
    expectFunctionalError(other, { status: 400, code: 'SQUAD_MEMBERSHIP_CONFLICT' });
    expect(removed.response?.status).toBeLessThan(300);
    expectFunctionalError(last, { status: 400, code: 'SQUAD_OWNER_REMOVE_REQUIRES_MULTIPLE_OWNERS' });
    expect(await getFunctionalPrisma().squadMembership.count({ where: { squadId: memberTeamId, status: 'ACTIVE' } })).toBe(1);
  });

  it('lets a commissioner hand a team\'s only owner seat to a new address, and refuses an owner replacing themselves with SQUAD_OWNER_REPLACE_SELF_FORBIDDEN', async () => {
    const { league, commissioner, member, memberTeamId } = await leagueWithMember();

    const self = await replaceSquadOwner({ throwOnError: false, client: member.client, path: { id: league.id, squadId: memberTeamId, userId: member.userId }, body: { email: createFunctionalEmail('self') } });
    const handed = await replaceSquadOwner({ throwOnError: false, client: commissioner.client, path: { id: league.id, squadId: memberTeamId, userId: member.userId }, body: { email: createFunctionalEmail('heir') } });

    expectFunctionalError(self, { status: 400, code: 'SQUAD_OWNER_REPLACE_SELF_FORBIDDEN' });
    expect(handed.response?.status).toBeLessThan(300);
    expect(handed.data?.invitation.status).toBe('PENDING');
    expect(handed.data?.invitation.replacementForUserId).toBe(member.userId);
  });

  it('refuses an owner invitation to an inactive team with 400 SQUAD_INACTIVE', async () => {
    const { league, commissioner, memberTeamId } = await leagueWithMember();
    await inactivateLeagueSquad({ client: commissioner.client, path: { id: league.id, squadId: memberTeamId } });

    const invited = await createSquadOwnerInvitation({ throwOnError: false, client: commissioner.client, path: { id: league.id, squadId: memberTeamId }, body: { email: createFunctionalEmail('late') } });

    expectFunctionalError(invited, { status: 400, code: 'SQUAD_INACTIVE' });
  });
});

describe('Team owner invitation refusals (#2687)', () => {
  it('refuses a second pending invitation for one address in the league with SQUAD_OWNER_INVITATION_DUPLICATE', async () => {
    const { league, commissioner, commissionerTeamId, memberTeamId } = await leagueWithMember();
    const email = createFunctionalEmail('twice');
    await createSquadOwnerInvitation({ client: commissioner.client, path: { id: league.id, squadId: commissionerTeamId }, body: { email } });

    const second = await createSquadOwnerInvitation({ throwOnError: false, client: commissioner.client, path: { id: league.id, squadId: memberTeamId }, body: { email } });

    expectFunctionalError(second, { status: 400, code: 'SQUAD_OWNER_INVITATION_DUPLICATE' });
  });

  it('refuses inviting a current league member as a co-owner with SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT', async () => {
    const { league, commissioner, member, commissionerTeamId } = await leagueWithMember();

    const invited = await createSquadOwnerInvitation({ throwOnError: false, client: commissioner.client, path: { id: league.id, squadId: commissionerTeamId }, body: { email: member.email } });

    expectFunctionalError(invited, { status: 400, code: 'SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT' });
  });

  it('refuses cancelling an invitation already accepted with SQUAD_OWNER_INVITATION_NOT_PENDING', async () => {
    const { league, commissioner, commissionerTeamId } = await leagueWithMember();
    const coOwner = await buildRegisteredUser();
    const invited = await createSquadOwnerInvitation({ client: commissioner.client, path: { id: league.id, squadId: commissionerTeamId }, body: { email: coOwner.email } });

    const revoked = await revokeSquadOwnerInvitation({ throwOnError: false, client: commissioner.client, path: { id: league.id, invitationId: invited.data?.invitation.id as string } });

    expectFunctionalError(revoked, { status: 400, code: 'SQUAD_OWNER_INVITATION_NOT_PENDING' });
  });

  it('refuses accepting a pending invitation from another account with SQUAD_OWNER_INVITATION_EMAIL_MISMATCH, and registering against one whose address now has an account with SQUAD_OWNER_INVITATION_ACCOUNT_EXISTS', async () => {
    const { league, commissioner, commissionerTeamId } = await leagueWithMember();
    const email = createFunctionalEmail('pending');
    const invited = await createSquadOwnerInvitation({ client: commissioner.client, path: { id: league.id, squadId: commissionerTeamId }, body: { email } });
    const inviteCode = invited.data?.invitation.inviteCode as string;
    const someoneElse = await buildRegisteredUser();

    const mismatched = await acceptTeamOwnerInvitation({ throwOnError: false, client: someoneElse.client, body: { inviteCode } });
    // The invited address signs up on its own, then tries the invitation's register-and-accept.
    await registerUser({ client: getSdkClient(), body: { username: `own-${randomUUID().slice(0, 8)}`, email, password: 'Own-pass-1!', firstName: 'Own', lastName: 'Signup' } });
    const registered = await registerWithTeamOwnerInvitation({
      throwOnError: false,
      client: getSdkClient(),
      body: { inviteCode, username: `late-${randomUUID().slice(0, 8)}`, password: 'Late-pass-1!', firstName: 'Late', lastName: 'Signup' },
    });

    expectFunctionalError(mismatched, { status: 400, code: 'SQUAD_OWNER_INVITATION_EMAIL_MISMATCH' });
    expectFunctionalError(registered, { status: 400, code: 'SQUAD_OWNER_INVITATION_ACCOUNT_EXISTS' });
  });
});

describe('A returning member\'s team (#2687)', () => {
  // Ending a team ends its owners' league memberships with it (#218), and rejoining restores the
  // team, so no league member is ever left with an ended team. The refusals that once guarded
  // that state were removed as dead code (#2820): meeting it now is a fault (a 500).
  it('restores the team of a member whose team was ended when they rejoin, so they enter a contest with it', async () => {
    const { league, commissioner, member, memberTeamId } = await leagueWithMember();
    const { contestId } = await seedContestFixture(league.id, { name: 'Return Contest', contestType: ContestType.TIERED, status: 'OPEN' });
    await inactivateLeagueSquad({ client: commissioner.client, path: { id: league.id, squadId: memberTeamId } });
    await join(commissioner, league.id, member);

    const entered = await enterContest({ throwOnError: false, client: member.client, path: { contestId } });

    expect(entered.response?.status).toBeLessThan(300);
    expect(entered.data?.entry.squadId).toBe(memberTeamId);
  });
});
