/**
 * Creating a league and accepting a league invitation each land whole or not at all (#2405): the
 * league, its commissioner and their team in one transaction; the membership, the team and the
 * invitation's use in another, the use counted in the database so two people cannot both take a
 * one-use link. The joiner's chosen team name and icon are written in that same transaction (#3131),
 * so a refused name refuses the join. Through the real routes, against real Postgres.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { ErrorEnvelope, LeagueContextResponse } from '@poolmaster/shared/dto';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { whileTableRefuses } from '../refused-writes';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A league of a commissioner of its own, with a one-use invite link. */
async function leagueWithOneUseLink() {
  const commissioner = await createTestUser({ displayName: 'Join Commissioner' });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload('Join League') });
  expect(created.statusCode).toBe(201);
  const leagueId = created.json<LeagueContextResponse>().league.id;
  const link = await getPrisma().leagueInvitation.create({
    data: { leagueId, inviteCode: `ONE${randomUUID().replace(/-/g, '').slice(0, 12)}`, inviteType: 'LINK', maxUses: 1, invitedBy: commissioner.user.id },
  });
  return { leagueId, link };
}

const accept = (headers: Record<string, string>, inviteCode: string, team: { teamName?: string; teamIconKey?: string } = {}) =>
  getApp().inject({ method: 'POST', url: API_ROUTES.invitations.accept, headers, payload: { inviteCode, ...team } });

/** Nothing of the join stuck: no membership, no team, and the link's use still there to take. */
async function expectNothingJoined(leagueId: string, userId: string, linkId: string) {
  await expect(getPrisma().leagueMembership.count({ where: { leagueId, userId } })).resolves.toBe(0);
  await expect(getPrisma().squad.count({ where: { leagueId, createdBy: userId } })).resolves.toBe(0);
  await expect(getPrisma().leagueInvitation.findUniqueOrThrow({ where: { id: linkId }, select: { currentUses: true, status: true } }))
    .resolves.toEqual({ currentUses: 0, status: 'PENDING' });
}

describe('joining a league happens whole or not at all', () => {
  it('seats one of two people joining at the same moment with the same team name and refuses the other with 400 LEAGUE_INVITATION_TEAM_NAME_TAKEN, never a server error', async () => {
    const { leagueId, link } = await leagueWithOneUseLink();
    await getPrisma().leagueInvitation.update({ where: { id: link.id }, data: { maxUses: 0 } });
    const [first, second] = await Promise.all([createTestUser({ displayName: 'Same Name One' }), createTestUser({ displayName: 'Same Name Two' })]);
    const joinAs = (headers: Record<string, string>) => getApp().inject({ method: 'POST', url: API_ROUTES.invitations.accept, headers, payload: { inviteCode: link.inviteCode, teamName: 'Twin Picks' } });

    const answers = await Promise.all([joinAs(first.headers), joinAs(second.headers)]);

    expect(answers.map((answer) => answer.statusCode).sort((a, b) => a - b)).toEqual([201, 400]);
    expect(answers.find((answer) => answer.statusCode === 400)?.json<ErrorEnvelope>().error.code).toBe('LEAGUE_INVITATION_TEAM_NAME_TAKEN');
    await expect(getPrisma().leagueMembership.count({ where: { leagueId, userId: { in: [first.user.id, second.user.id] } } })).resolves.toBe(1);
    await expect(getPrisma().squad.count({ where: { leagueId, name: 'Twin Picks' } })).resolves.toBe(1);
  });

  it('seats exactly one of two people accepting a one-use link at the same moment, and refuses the other with LEAGUE_INVITATION_EXHAUSTED', async () => {
    const { leagueId, link } = await leagueWithOneUseLink();
    const [first, second] = await Promise.all([createTestUser({ displayName: 'Racer One' }), createTestUser({ displayName: 'Racer Two' })]);

    const answers = await Promise.all([accept(first.headers, link.inviteCode), accept(second.headers, link.inviteCode)]);

    expect(answers.map((answer) => answer.statusCode).sort((a, b) => a - b)).toEqual([201, 400]);
    expect(answers.find((answer) => answer.statusCode === 400)?.json<ErrorEnvelope>().error.code).toBe('LEAGUE_INVITATION_EXHAUSTED');
    const members = await getPrisma().leagueMembership.count({ where: { leagueId, userId: { in: [first.user.id, second.user.id] } } });
    const teams = await getPrisma().squadMembership.count({ where: { leagueId, userId: { in: [first.user.id, second.user.id] } } });
    expect([members, teams]).toEqual([1, 1]);
    await expect(getPrisma().leagueInvitation.findUniqueOrThrow({ where: { id: link.id }, select: { currentUses: true, status: true } }))
      .resolves.toEqual({ currentUses: 1, status: 'ACCEPTED' });
  });

  it('seats both of two people accepting an unlimited link at the same moment, counting both uses', async () => {
    const { leagueId, link } = await leagueWithOneUseLink();
    await getPrisma().leagueInvitation.update({ where: { id: link.id }, data: { maxUses: 0 } });
    const [first, second] = await Promise.all([createTestUser({ displayName: 'Open One' }), createTestUser({ displayName: 'Open Two' })]);

    const answers = await Promise.all([accept(first.headers, link.inviteCode), accept(second.headers, link.inviteCode)]);

    expect(answers.map((answer) => answer.statusCode)).toEqual([201, 201]);
    await expect(getPrisma().leagueMembership.count({ where: { leagueId, userId: { in: [first.user.id, second.user.id] } } })).resolves.toBe(2);
    await expect(getPrisma().leagueInvitation.findUniqueOrThrow({ where: { id: link.id }, select: { currentUses: true, status: true } }))
      .resolves.toEqual({ currentUses: 2, status: 'PENDING' });
  });

  it('leaves no membership and an unused invitation when the joiner\'s team cannot be made, so a retry after the fix joins them', async () => {
    const { leagueId, link } = await leagueWithOneUseLink();
    const joiner = await createTestUser({ displayName: 'Nameless Joiner' });
    await getPrisma().user.update({ where: { id: joiner.user.id }, data: { firstName: '' } });

    const refused = await accept(joiner.headers, link.inviteCode);

    expect(refused.json<ErrorEnvelope>().error.code).toBe('SQUAD_OWNER_RESOLUTION_FAILED');
    await expect(getPrisma().leagueMembership.count({ where: { leagueId, userId: joiner.user.id } })).resolves.toBe(0);
    await expect(getPrisma().leagueInvitation.findUniqueOrThrow({ where: { id: link.id }, select: { currentUses: true, status: true, acceptedBy: true } }))
      .resolves.toEqual({ currentUses: 0, status: 'PENDING', acceptedBy: null });

    await getPrisma().user.update({ where: { id: joiner.user.id }, data: { firstName: 'Named' } });
    expect((await accept(joiner.headers, link.inviteCode)).statusCode).toBe(201);
  });

  it('joins with the team name and icon the joiner chose, written with the membership in one request', async () => {
    const { leagueId, link } = await leagueWithOneUseLink();
    const joiner = await createTestUser({ displayName: 'Choosing Joiner' });

    const joined = await accept(joiner.headers, link.inviteCode, { teamName: 'Beer Bellies', teamIconKey: 'TURBO_TURTLE_MIDNIGHT' });

    expect(joined.statusCode).toBe(201);
    await expect(getPrisma().squad.findFirstOrThrow({ where: { leagueId, createdBy: joiner.user.id }, select: { name: true, iconKey: true, status: true } }))
      .resolves.toEqual({ name: 'Beer Bellies', iconKey: 'TURBO_TURTLE_MIDNIGHT', status: 'ACTIVE' });
  });

  it('refuses the whole join with LEAGUE_INVITATION_TEAM_NAME_TAKEN when the chosen team name is another team\'s, leaving no membership, no team and the link unused', async () => {
    const { leagueId, link } = await leagueWithOneUseLink();
    const joiner = await createTestUser({ displayName: 'Copying Joiner' });
    const { name: takenName } = await getPrisma().squad.findFirstOrThrow({ where: { leagueId }, select: { name: true } });

    const refused = await accept(joiner.headers, link.inviteCode, { teamName: takenName });

    expect(refused.statusCode).toBe(400);
    expect(refused.json<ErrorEnvelope>().error.code).toBe('LEAGUE_INVITATION_TEAM_NAME_TAKEN');
    await expectNothingJoined(leagueId, joiner.user.id, link.id);
    expect((await accept(joiner.headers, link.inviteCode, { teamName: 'Somebody Else' })).statusCode).toBe(201);
  });

  it('leaves no membership and the link unused when the database refuses the team made with the chosen name, a write after the membership\'s', async () => {
    const { leagueId, link } = await leagueWithOneUseLink();
    const joiner = await createTestUser({ displayName: 'Refused Joiner' });

    const refused = await whileTableRefuses(getPrisma(), 'squads', 'INSERT', () =>
      accept(joiner.headers, link.inviteCode, { teamName: 'Never Saved', teamIconKey: 'TURBO_TURTLE_MIDNIGHT' }), "NEW.name = 'Never Saved'");

    expect(refused.statusCode).toBe(500);
    await expectNothingJoined(leagueId, joiner.user.id, link.id);
  });

  it('leaves no league and no membership when the creator\'s team cannot be made', async () => {
    const creator = await createTestUser({ displayName: 'Nameless Creator' });
    await getPrisma().user.update({ where: { id: creator.user.id }, data: { firstName: '' } });
    const payload = buildCreateLeaguePayload('Half Made League');

    const refused = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: creator.headers, payload });

    expect(refused.json<ErrorEnvelope>().error.code).toBe('SQUAD_OWNER_RESOLUTION_FAILED');
    await expect(getPrisma().league.count({ where: { leagueCode: payload.leagueCode } })).resolves.toBe(0);
    await expect(getPrisma().leagueMembership.count({ where: { userId: creator.user.id } })).resolves.toBe(0);
  });
});
