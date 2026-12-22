/**
 * A create sent twice at once answers as it does when sent twice in a row (#2869): one request
 * makes the row, and the other gets the route's typed refusal (or, for adding a team owner, the
 * membership the first one made), never a 500. Each route checks for a conflict before it writes,
 * so both requests pass the check and the second write loses at the database's unique index; the
 * repository names the index it lost to and the service answers with its own refusal. Through
 * the real routes, against real Postgres.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { ErrorEnvelope, LeagueContextResponse, SquadMembershipResponse } from '@poolmaster/shared/dto';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { waitUntilBlockedBy } from '../contest-lock';
import { holdMemberLock } from '../member-lock';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const uniqueCode = (prefix: string) => `${prefix}${randomUUID().replace(/-/g, '').slice(0, 12)}`;

/** The two answers, the success first: each pair holds one success and one other answer. */
function successAndOther(answers: LightMyRequestResponse[], success: number) {
  const winner = answers.find((answer) => answer.statusCode === success);
  const other = answers.find((answer) => answer !== winner);
  if (!winner || !other) throw new Error(`Expected one ${success} among ${answers.map((answer) => answer.statusCode).join(', ')}`);
  return { winner, other };
}

const refusal = (answer: LightMyRequestResponse) => [answer.statusCode, answer.json<ErrorEnvelope>().error.code];

/** A league of a commissioner of its own, and the commissioner's team. */
async function leagueWithCommissioner() {
  const commissioner = await createTestUser({ displayName: 'Double Commissioner' });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload('Double League') });
  expect(created.statusCode).toBe(201);
  const leagueId = created.json<LeagueContextResponse>().league.id;
  const { squadId } = await getPrisma().squadMembership.findFirstOrThrow({ where: { leagueId, userId: commissioner.user.id } });
  return { commissioner, leagueId, squadId };
}

/** A member of the league with no team yet, as one is after leaving their team's ownership. */
async function memberWithoutTeam(leagueId: string, displayName: string) {
  const member = await createTestUser({ displayName });
  await getPrisma().leagueMembership.create({ data: { leagueId, userId: member.user.id, role: 'MEMBER', status: 'ACTIVE', joinedAt: new Date() } });
  return member;
}

describe('a create sent twice at once', () => {
  it('registerUser makes one account and refuses the other request with 409 ACCOUNT_EMAIL_TAKEN, the address the first one took, not a 500', async () => {
    const email = `double-${randomUUID()}@integration.test`;
    const payload = { username: email, email, password: 'Double-submit-1!', firstName: 'Double', lastName: 'Register' };
    const send = () => getApp().inject({ method: 'POST', url: API_ROUTES.auth.register, remoteAddress: '198.51.100.20', payload });

    const { other } = successAndOther(await Promise.all([send(), send()]), 201);

    expect(refusal(other)).toEqual([409, 'ACCOUNT_EMAIL_TAKEN']);
    await expect(getPrisma().user.count({ where: { email } })).resolves.toBe(1);
  });

  it('createLeague makes one league and refuses the other request with 409 LEAGUE_CODE_CONFLICT, not a 500', async () => {
    const creator = await createTestUser({ displayName: 'Double Creator' });
    const payload = buildCreateLeaguePayload('Twice Sent League');
    const send = () => getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: creator.headers, payload });

    const { other } = successAndOther(await Promise.all([send(), send()]), 201);

    expect(refusal(other)).toEqual([409, 'LEAGUE_CODE_CONFLICT']);
    await expect(getPrisma().league.count({ where: { leagueCode: payload.leagueCode } })).resolves.toBe(1);
    await expect(getPrisma().leagueMembership.count({ where: { userId: creator.user.id } })).resolves.toBe(1);
  });

  it('createLeagueSquad makes one team and refuses the other request with 400 SQUAD_NAME_TAKEN, the name the first one took, not a 500', async () => {
    const { leagueId } = await leagueWithCommissioner();
    const member = await memberWithoutTeam(leagueId, 'Teamless Member');
    const send = () => getApp().inject({ method: 'POST', url: API_ROUTES.squads.list(leagueId), headers: member.headers, payload: { name: 'Twice Named' } });

    const { other } = successAndOther(await Promise.all([send(), send()]), 201);

    expect(refusal(other)).toEqual([400, 'SQUAD_NAME_TAKEN']);
    await expect(getPrisma().squad.count({ where: { leagueId, name: 'Twice Named' } })).resolves.toBe(1);
    await expect(getPrisma().squadMembership.count({ where: { leagueId, userId: member.user.id } })).resolves.toBe(1);
  });

  it('createLeagueSquad sent at once under two names makes one team and refuses the other request with 400 SQUAD_MEMBERSHIP_CONFLICT, one team per member, not a 500', async () => {
    const { leagueId } = await leagueWithCommissioner();
    const member = await memberWithoutTeam(leagueId, 'Defaulted Member');
    // The second request's team name is free, so it loses at the member's one team per league.
    const send = (name: string) => getApp().inject({ method: 'POST', url: API_ROUTES.squads.list(leagueId), headers: member.headers, payload: { name } });

    const { other } = successAndOther(await Promise.all([send('First Name'), send('Second Name')]), 201);

    expect(refusal(other)).toEqual([400, 'SQUAD_MEMBERSHIP_CONFLICT']);
    await expect(getPrisma().squadMembership.count({ where: { leagueId, userId: member.user.id } })).resolves.toBe(1);
    await expect(getPrisma().squad.count({ where: { leagueId, name: { in: ['First Name', 'Second Name'] } } })).resolves.toBe(1);
  });

  it('addSquadOwner seats the owner once and answers the other request 201 with the same membership, as a repeat does, not a 500', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner();
    const owner = await memberWithoutTeam(leagueId, 'Second Owner');
    const send = () => getApp().inject({ method: 'POST', url: API_ROUTES.squads.addMember(leagueId, squadId), headers: commissioner.headers, payload: { userId: owner.user.id } });

    const answers = await Promise.all([send(), send()]);

    expect(answers.map((answer) => answer.statusCode)).toEqual([201, 201]);
    const [first, second] = answers.map((answer) => answer.json<SquadMembershipResponse>().membership.id);
    expect(second).toBe(first);
    await expect(getPrisma().squadMembership.count({ where: { leagueId, userId: owner.user.id } })).resolves.toBe(1);
  });

  it('acceptTeamOwnerInvitation seats the invitee once and refuses the other request with 400 SQUAD_OWNER_INVITATION_ALREADY_ACCEPTED, as an accept sent again does, not a 500', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner();
    const invitee = await createTestUser({ displayName: 'Invited Owner' });
    const invitation = await getPrisma().squadOwnerInvitation.create({
      data: { leagueId, squadId, email: invitee.user.email, inviteCode: uniqueCode('TWICE'), invitedBy: commissioner.user.id, expiresAt: new Date(Date.now() + 86_400_000) },
    });
    const send = () => getApp().inject({ method: 'POST', url: '/api/v1/team-invitations/accept', headers: invitee.headers, payload: { inviteCode: invitation.inviteCode } });

    const { other } = successAndOther(await Promise.all([send(), send()]), 201);

    expect(refusal(other)).toEqual([400, 'SQUAD_OWNER_INVITATION_ALREADY_ACCEPTED']);
    await expect(getPrisma().leagueMembership.count({ where: { leagueId, userId: invitee.user.id } })).resolves.toBe(1);
    await expect(getPrisma().squadMembership.count({ where: { leagueId, userId: invitee.user.id } })).resolves.toBe(1);
  });

  it('registerWithTeamOwnerInvitation makes one account and refuses the other request with 409 ACCOUNT_EMAIL_TAKEN, the address the first one took, not a 500', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner();
    const email = `invited-${randomUUID()}@integration.test`;
    const invitation = await getPrisma().squadOwnerInvitation.create({
      data: { leagueId, squadId, email, inviteCode: uniqueCode('TWICEREG'), invitedBy: commissioner.user.id, expiresAt: new Date(Date.now() + 86_400_000) },
    });
    const payload = { inviteCode: invitation.inviteCode, username: `twice-${randomUUID().slice(0, 8)}`, password: 'Double-submit-1!', firstName: 'Invited', lastName: 'Twice' };
    const send = () => getApp().inject({ method: 'POST', url: '/api/v1/team-invitations/register', remoteAddress: '198.51.100.21', payload });

    const { other } = successAndOther(await Promise.all([send(), send()]), 201);

    expect(refusal(other)).toEqual([409, 'ACCOUNT_EMAIL_TAKEN']);
    await expect(getPrisma().user.count({ where: { email } })).resolves.toBe(1);
    await expect(getPrisma().squadMembership.count({ where: { leagueId, squadId, user: { email } } })).resolves.toBe(1);
  });
});

describe('a profile save sent at the same moment as another account\'s, both taking the same identifier (#3211)', () => {
  /** Each user's own profile save, taking `changes` with their own names. */
  const saveProfile = (user: Awaited<ReturnType<typeof createTestUser>>, changes: { email: string; username?: string }) => getApp().inject({
    method: 'PUT',
    url: `/api/v1/users/${user.user.id}/profile`,
    headers: user.headers,
    payload: { firstName: 'Same', lastName: 'Moment', ...changes },
  });

  it('updateUserProfile refuses a save with 409 ACCOUNT_EMAIL_TAKEN when another account takes the address after the save\'s check and before its write commits, not a 500', async () => {
    const [saver, taker] = await Promise.all([createTestUser({ displayName: 'Email Saver' }), createTestUser({ displayName: 'Email Taker' })]);
    const email = `same-moment-${randomUUID()}@integration.test`;
    // The other account's save, under way on another connection: it has written the address and not yet committed.
    const holder = holdMemberLock(getPrisma(), taker.user.id, (tx) => tx.user.update({ where: { id: taker.user.id }, data: { email } }));
    const holderPid = await holder.ready;

    const saving = saveProfile(saver, { email });
    await waitUntilBlockedBy(getPrisma(), holderPid).finally(() => holder.release());

    expect(refusal(await saving)).toEqual([409, 'ACCOUNT_EMAIL_TAKEN']);
    await expect(getPrisma().user.findMany({ where: { email }, select: { id: true } })).resolves.toEqual([{ id: taker.user.id }]);
  });

  it('updateUserProfile refuses a save with 409 ACCOUNT_USERNAME_TAKEN when another account takes the username after the save\'s check and before its write commits, not a 500', async () => {
    const [saver, taker] = await Promise.all([createTestUser({ displayName: 'Username Saver' }), createTestUser({ displayName: 'Username Taker' })]);
    const username = `same-${randomUUID().slice(0, 12)}`;
    // The other account's save, under way on another connection: it has written the username and not yet committed.
    const holder = holdMemberLock(getPrisma(), taker.user.id, (tx) => tx.user.update({ where: { id: taker.user.id }, data: { username } }));
    const holderPid = await holder.ready;

    const saving = saveProfile(saver, { email: saver.user.email, username });
    await waitUntilBlockedBy(getPrisma(), holderPid).finally(() => holder.release());

    expect(refusal(await saving)).toEqual([409, 'ACCOUNT_USERNAME_TAKEN']);
    await expect(getPrisma().user.findMany({ where: { username }, select: { id: true } })).resolves.toEqual([{ id: taker.user.id }]);
  });
});
