/**
 * #4627 — a co-owner invitation to an address that has an account is pending, as to any other
 * address. The same invitation sent twice at once writes one and sends one email, and the second
 * request answers what it answers when sent again afterwards: SQUAD_OWNER_INVITATION_DUPLICATE
 * (#2870). The account is seated when it accepts through the link, never before.
 * Through the real route, against real Postgres.
 */
import { expect } from '@jest/globals';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { ErrorEnvelope, LeagueContextResponse } from '@poolmaster/shared/dto';
import type { Response } from 'light-my-request';
import { expectDefined } from '../../support/expect-defined';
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

const seatsOf = (squadId: string, userId: string) => getPrisma().squadMembership.count({ where: { squadId, userId, status: 'ACTIVE' } });

describe('inviting a co-owner who has an account, twice at once', () => {
  it.each([
    ['an account new to the league', false],
    ['a former member', true],
  ])('writes one pending invitation with one email for %s, refuses the second request with SQUAD_OWNER_INVITATION_DUPLICATE as a repeat is, and seats them once when they accept', async (who, wasMember) => {
    const { commissioner, leagueId, squadId } = await leagueWithCommissioner(wasMember ? 'Former Twice' : 'Account Twice');
    const invitee = await createTestUser({ displayName: `Invitee ${who}` });
    if (wasMember) await getPrisma().leagueMembership.create({ data: { leagueId, userId: invitee.user.id, role: 'MEMBER', status: 'INACTIVE', joinedAt: new Date() } });

    const answers = await Promise.all([1, 2].map(() => invite(commissioner, leagueId, squadId, invitee.user.email)));
    const again = await invite(commissioner, leagueId, squadId, invitee.user.email);

    expect(answers.map((answer) => answer.statusCode).sort((a, b) => a - b)).toEqual([201, 409]);
    const refused = expectDefined(answers.find((answer) => answer.statusCode === 409), 'the refused request');
    expect(refused.json<ErrorEnvelope>().error.code).toBe('SQUAD_OWNER_INVITATION_DUPLICATE');
    expect(again.json<ErrorEnvelope>().error.code).toBe('SQUAD_OWNER_INVITATION_DUPLICATE');
    const invitations = await getPrisma().squadOwnerInvitation.findMany({ where: { leagueId, email: invitee.user.email } });
    expect(invitations.map(({ status }) => status)).toEqual(['PENDING']);
    expect(await getPrisma().emailMessage.count({ where: { leagueId, recipientEmail: invitee.user.email, templateKey: 'SQUAD_OWNER_INVITE', adminCopyOfEmailMessageId: null } })).toBe(1);
    expect(await seatsOf(squadId, invitee.user.id)).toBe(0);

    const accepted = await getApp().inject({ method: 'POST', url: '/api/v1/team-invitations/accept', headers: invitee.headers, payload: { inviteCode: invitations[0]?.inviteCode } });

    expect(accepted.statusCode).toBe(201);
    expect(await seatsOf(squadId, invitee.user.id)).toBe(1);
  });
});
