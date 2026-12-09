/**
 * #2948 — a former member of a league accepting a league invite link twice at once, or a link
 * and a co-owner invitation at once, is reactivated once and the commissioners are told once.
 * Through the real routes, against real Postgres.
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

const code = (prefix: string) => `${prefix}${randomUUID().replace(/-/g, '').slice(0, 12)}`;

/** A league, its commissioner's team, a former (INACTIVE) member and an unlimited invite link. */
async function leagueWithFormerMember(name: string) {
  const commissioner = await createTestUser({ displayName: `${name} Commissioner` });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload(name) });
  expect(created.statusCode).toBe(201);
  const leagueId = created.json<LeagueContextResponse>().league.id;
  const { squadId } = await getPrisma().squadMembership.findFirstOrThrow({ where: { leagueId, userId: commissioner.user.id } });
  const former = await createTestUser({ displayName: `${name} Former Member` });
  await getPrisma().leagueMembership.create({ data: { leagueId, userId: former.user.id, role: 'MEMBER', status: 'INACTIVE', joinedAt: new Date('2026-01-01T00:00:00Z') } });
  const link = await getPrisma().leagueInvitation.create({
    data: { leagueId, inviteCode: code('LINK'), inviteType: 'LINK', maxUses: 0, invitedBy: commissioner.user.id, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  const acceptLink = () => getApp().inject({ method: 'POST', url: API_ROUTES.invitations.accept, headers: former.headers, payload: { inviteCode: link.inviteCode } });
  return { commissioner, leagueId, squadId, former, acceptLink };
}

const joinedNotices = (leagueId: string) => getPrisma().emailMessage.count({ where: { leagueId, templateKey: 'LEAGUE_MEMBER_JOINED' } });

describe('accepting a league invite link twice at once', () => {
  it('reactivates a former member once and tells the commissioners once, and the second request answers as an accept sent again does', async () => {
    const { leagueId, former, acceptLink } = await leagueWithFormerMember('Link Twice');

    const answers = await Promise.all([acceptLink(), acceptLink()]);
    await drainBackgroundJobs();
    const again = await acceptLink();

    expect(answers.map((answer) => answer.statusCode).sort((a, b) => a - b)).toEqual([201, again.statusCode].sort((a, b) => a - b));
    expect(answers.find((answer) => answer.statusCode === again.statusCode)?.json<ErrorEnvelope>().error.code).toBe(again.json<ErrorEnvelope>().error.code);
    await expect(getPrisma().leagueMembership.count({ where: { leagueId, userId: former.user.id, status: 'ACTIVE' } })).resolves.toBe(1);
    await expect(getPrisma().squadMembership.count({ where: { leagueId, userId: former.user.id, status: 'ACTIVE' } })).resolves.toBe(1);
    await expect(joinedNotices(leagueId)).resolves.toBe(1);
  });

  it('reactivates a former member once when a link accept and a co-owner invitation accept arrive at once, telling the commissioners once', async () => {
    const { commissioner, leagueId, squadId, former, acceptLink } = await leagueWithFormerMember('Link And Owner');
    const { inviteCode } = await getPrisma().squadOwnerInvitation.create({
      data: { leagueId, squadId, email: former.user.email, inviteCode: code('OWNER'), invitedBy: commissioner.user.id, expiresAt: new Date(Date.now() + 86_400_000) },
    });
    const acceptOwner = () => getApp().inject({ method: 'POST', url: '/api/v1/team-invitations/accept', headers: former.headers, payload: { inviteCode } });

    const answers = await Promise.all([acceptLink(), acceptOwner()]);
    await drainBackgroundJobs();

    // Whichever waits on the league's lock finds the other's member: the link answers
    // LEAGUE_ALREADY_MEMBER, the co-owner invitation SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT.
    const [link, owner] = answers.map((answer) => (answer.statusCode < 300 ? 'joined' : answer.json<ErrorEnvelope>().error.code));
    expect([
      ['joined', 'SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT'],
      ['LEAGUE_ALREADY_MEMBER', 'joined'],
    ]).toContainEqual([link, owner]);
    await expect(getPrisma().leagueMembership.count({ where: { leagueId, userId: former.user.id, status: 'ACTIVE' } })).resolves.toBe(1);
    await expect(getPrisma().squadMembership.count({ where: { leagueId, userId: former.user.id, status: 'ACTIVE' } })).resolves.toBe(1);
    await expect(joinedNotices(leagueId)).resolves.toBe(1);
  });
});
