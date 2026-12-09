/**
 * #2926 — a former member of the league accepting a co-owner invitation twice at once is seated
 * once and the commissioners are told once; the second request answers what an accept sent again
 * afterwards answers. Through the real route, against real Postgres.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { ErrorEnvelope, LeagueContextResponse } from '@poolmaster/shared/dto';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  drainBackgroundJobs,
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

describe('accepting a co-owner invitation twice at once', () => {
  it('seats a former member once and tells the commissioners once, and the second request answers as an accept sent again does', async () => {
    const commissioner = await createTestUser({ displayName: 'Accept Twice Commissioner' });
    const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload('Accept Twice') });
    expect(created.statusCode).toBe(201);
    const leagueId = created.json<LeagueContextResponse>().league.id;
    const { squadId } = await getPrisma().squadMembership.findFirstOrThrow({ where: { leagueId, userId: commissioner.user.id } });
    const invitee = await createTestUser({ displayName: 'Former Member' });
    await getPrisma().leagueMembership.create({ data: { leagueId, userId: invitee.user.id, role: 'MEMBER', status: 'INACTIVE', joinedAt: new Date('2026-01-01T00:00:00Z') } });
    const { inviteCode } = await getPrisma().squadOwnerInvitation.create({
      data: { leagueId, squadId, email: invitee.user.email, inviteCode: `TWICE${randomUUID().replace(/-/g, '').slice(0, 12)}`, invitedBy: commissioner.user.id, expiresAt: new Date(Date.now() + 86_400_000) },
    });
    const accept = () => getApp().inject({ method: 'POST', url: '/api/v1/team-invitations/accept', headers: invitee.headers, payload: { inviteCode } });

    const answers = await Promise.all([accept(), accept()]);
    await drainBackgroundJobs();
    const again = await accept();

    expect(answers.map((answer) => answer.statusCode).sort((a, b) => a - b)).toEqual([201, again.statusCode]);
    expect(answers.find((answer) => answer.statusCode !== 201)?.json<ErrorEnvelope>().error.code).toBe(again.json<ErrorEnvelope>().error.code);
    await expect(getPrisma().squadMembership.count({ where: { leagueId, userId: invitee.user.id, status: 'ACTIVE' } })).resolves.toBe(1);
    await expect(getPrisma().emailMessage.count({ where: { leagueId, templateKey: 'LEAGUE_MEMBER_JOINED' } })).resolves.toBe(1);
  });
});
