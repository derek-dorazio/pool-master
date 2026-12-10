/**
 * A league keeps at least one active commissioner, checked once inside the write under the
 * league's row lock (#2409): two commissioners demoting each other at the same moment leave
 * exactly one. Through the real routes, against real Postgres.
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
  withoutJsonBodyHeaders,
} from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A league run by two commissioners: its creator, and a member who joined and was promoted. */
async function leagueOfTwoCommissioners() {
  const first = await createTestUser({ displayName: 'First Commissioner' });
  const second = await createTestUser({ displayName: 'Second Commissioner' });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: first.headers, payload: buildCreateLeaguePayload('Two Commissioners') });
  const leagueId = created.json<LeagueContextResponse>().league.id;
  const link = await getPrisma().leagueInvitation.create({
    data: { leagueId, inviteCode: `TWO${randomUUID().replace(/-/g, '').slice(0, 12)}`, inviteType: 'LINK', maxUses: 0, invitedBy: first.user.id },
  });
  expect((await getApp().inject({ method: 'POST', url: API_ROUTES.invitations.accept, headers: second.headers, payload: { inviteCode: link.inviteCode } })).statusCode).toBe(201);
  expect((await setRole(first.headers, leagueId, second.user.id, 'COMMISSIONER')).statusCode).toBe(200);
  return { leagueId, first, second };
}

const setRole = (headers: Record<string, string>, leagueId: string, userId: string, role: 'COMMISSIONER' | 'MEMBER') =>
  getApp().inject({ method: 'PUT', url: `/api/v1/leagues/${leagueId}/members/${userId}/role`, headers, payload: { role } });

describe('a league keeps an active commissioner', () => {
  it('lets one of two commissioners demoting each other at the same moment through, and refuses the other as the last commissioner, or as no longer one when the first demotion committed before its permission check', async () => {
    const { leagueId, first, second } = await leagueOfTwoCommissioners();

    const answers = await Promise.all([
      setRole(first.headers, leagueId, second.user.id, 'MEMBER'),
      setRole(second.headers, leagueId, first.user.id, 'MEMBER'),
    ]);

    // The other request's permission check runs before its unit of work, so it may read the
    // demotion the first one has just committed: it is then no commissioner, and is refused as such.
    expect(answers.filter((answer) => answer.statusCode === 200)).toHaveLength(1);
    const refusal = answers.find((answer) => answer.statusCode !== 200);
    expect([
      '400 LEAGUE_LAST_COMMISSIONER_REQUIRED',
      '403 LEAGUE_PERMISSION_DENIED',
    ]).toContain(`${String(refusal?.statusCode)} ${String(refusal?.json<ErrorEnvelope>().error.code)}`);
    await expect(getPrisma().leagueMembership.count({ where: { leagueId, role: 'COMMISSIONER', status: 'ACTIVE' } })).resolves.toBe(1);
  });

  it('lets one of two commissioners leaving at the same moment go, and refuses the other', async () => {
    const { leagueId, first, second } = await leagueOfTwoCommissioners();
    const leave = (headers: Record<string, string>) =>
      getApp().inject({ method: 'DELETE', url: API_ROUTES.leagues.leave(leagueId), headers: withoutJsonBodyHeaders(headers) });

    const answers = await Promise.all([leave(first.headers), leave(second.headers)]);

    expect(answers.map((answer) => answer.statusCode).sort((a, b) => a - b)).toEqual([200, 400]);
    expect(answers.find((answer) => answer.statusCode === 400)?.json<ErrorEnvelope>().error.code).toBe('LEAGUE_LAST_COMMISSIONER_REQUIRED');
    await expect(getPrisma().leagueMembership.count({ where: { leagueId, role: 'COMMISSIONER', status: 'ACTIVE' } })).resolves.toBe(1);
  });
});
