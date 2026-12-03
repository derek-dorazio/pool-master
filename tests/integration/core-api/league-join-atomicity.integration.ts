/**
 * Creating a league and accepting a league invitation each land whole or not at all (#2405): the
 * league, its commissioner and their team in one transaction; the membership, the team and the
 * invitation's use in another, the use counted in the database so two people cannot both take a
 * one-use link. Through the real routes, against real Postgres.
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

const accept = (headers: Record<string, string>, inviteCode: string) =>
  getApp().inject({ method: 'POST', url: API_ROUTES.invitations.accept, headers, payload: { inviteCode } });

describe('joining a league happens whole or not at all', () => {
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
