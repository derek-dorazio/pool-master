/**
 * #2896 — inviting a co-owner whose address already has an account seats them at once. The same
 * invitation sent twice at once seats them once and sends one "added" email, and the second request
 * answers what it answers when sent again afterwards: SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT.
 * Through the real route, against real Postgres.
 */
import { expect } from '@jest/globals';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { ErrorEnvelope, LeagueContextResponse } from '@poolmaster/shared/dto';
import type { Response } from 'light-my-request';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  type TestUserResult,
} from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A league of a commissioner of its own, and the commissioner's team. */
async function leagueWithCommissioner(name: string) {
  const commissioner = await createTestUser({ displayName: `${name} Commissioner` });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload(name) });
  expect(created.statusCode).toBe(201);
  const leagueId = created.json<LeagueContextResponse>().league.id;
  const { squadId } = await getPrisma().squadMembership.findFirstOrThrow({ where: { leagueId, userId: commissioner.user.id } });
  return { commissioner, leagueId, squadId };
}

function invite(caller: TestUserResult, leagueId: string, squadId: string, email: string): Promise<Response> {
  return getApp().inject({ method: 'POST', url: `/api/v1/leagues/${leagueId}/squads/${squadId}/owner-invitations`, headers: caller.headers, payload: { email } });
}

/** The two answers, the seats and the "added" emails left by the same invitation sent twice at once. */
async function sentTwiceAtOnce(name: string, before?: (leagueId: string, userId: string) => Promise<void>) {
  const { commissioner, leagueId, squadId } = await leagueWithCommissioner(name);
  const invitee = await createTestUser({ displayName: `${name} Invitee` });
  await before?.(leagueId, invitee.user.id);

  const answers = await Promise.all([1, 2].map(() => invite(commissioner, leagueId, squadId, invitee.user.email)));

  return {
    statuses: answers.map((answer) => answer.statusCode).sort((a, b) => a - b),
    refusal: answers.find((answer) => answer.statusCode !== 201)?.json<ErrorEnvelope>().error.code,
    seats: await getPrisma().squadMembership.count({ where: { leagueId, squadId, userId: invitee.user.id, status: 'ACTIVE' } }),
    invitations: await getPrisma().squadOwnerInvitation.count({ where: { leagueId, email: invitee.user.email } }),
    addedEmails: await getPrisma().emailMessage.count({ where: { leagueId, recipientEmail: invitee.user.email, templateKey: 'SQUAD_OWNER_ADDED' } }),
    again: await invite(commissioner, leagueId, squadId, invitee.user.email),
  };
}

describe('inviting a co-owner who has an account, twice at once', () => {
  it('seats them once with one invitation and one email, and the second request answers SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT as a repeat does', async () => {
    const sent = await sentTwiceAtOnce('Account Twice');

    expect(sent.statuses).toEqual([201, 400]);
    expect(sent.refusal).toBe('SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT');
    expect(sent.again.json<ErrorEnvelope>().error.code).toBe(sent.refusal);
    expect(sent).toMatchObject({ seats: 1, invitations: 1, addedEmails: 1 });
  });

  it('seats a former member once with one invitation and one email, and the second request answers SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT', async () => {
    const sent = await sentTwiceAtOnce('Former Twice', async (leagueId, userId) => {
      await getPrisma().leagueMembership.create({ data: { leagueId, userId, role: 'MEMBER', status: 'INACTIVE', joinedAt: new Date() } });
    });

    expect(sent.statuses).toEqual([201, 400]);
    expect(sent.refusal).toBe('SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT');
    expect(sent.again.json<ErrorEnvelope>().error.code).toBe(sent.refusal);
    expect(sent).toMatchObject({ seats: 1, invitations: 1, addedEmails: 1 });
  });
});
