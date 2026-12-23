/**
 * The welcome email a league join sends the joiner (#3646) is a job of its own, queued in the
 * join's unit of work: an outbox write that fails cannot fail the join, nor is the email lost.
 * Through the real accept route, against real Postgres.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { LeagueContextResponse } from '@poolmaster/shared/dto';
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
import { whileTableRefuses } from '../refused-writes';
import { expectJobQueuedAgainWritesNothing } from '../run-twice';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A league, its commissioner, an unlimited invite link and someone about to join by it. */
async function leagueWithLink() {
  const commissioner = await createTestUser({ displayName: 'Welcome Commissioner' });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload('Welcome League') });
  expect(created.statusCode).toBe(201);
  const leagueId = created.json<LeagueContextResponse>().league.id;
  const link = await getPrisma().leagueInvitation.create({
    data: { leagueId, inviteCode: `WELCOME${randomUUID().replace(/-/g, '').slice(0, 12)}`, inviteType: 'LINK', maxUses: 0, invitedBy: commissioner.user.id, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  const joiner = await createTestUser({ displayName: 'Welcome Joiner' });
  const accept = () => getApp().inject({ method: 'POST', url: API_ROUTES.invitations.accept, headers: joiner.headers, payload: { inviteCode: link.inviteCode } });
  return { leagueId, link, joiner, accept };
}

const welcomes = (leagueId: string) => getPrisma().emailMessage.count({ where: { leagueId, templateKey: 'LEAGUE_JOIN_SUCCESS' } });

describe('the welcome email a league join sends the joiner', () => {
  it('commits a join whose welcome email write the database refuses, and sends the welcome once the job queued with the join runs', async () => {
    const { leagueId, joiner, accept } = await leagueWithLink();

    // A real write failure inside the join's transaction: the outbox refuses the welcome only.
    const joined = await whileTableRefuses(getPrisma(), 'email_messages', 'INSERT', accept, "NEW.template_key = 'LEAGUE_JOIN_SUCCESS'");

    expect(joined.statusCode).toBe(201);
    await expect(getPrisma().leagueMembership.count({ where: { leagueId, userId: joiner.user.id, status: 'ACTIVE' } })).resolves.toBe(1);
    await expect(welcomes(leagueId)).resolves.toBe(0);

    await drainBackgroundJobs();

    await expect(getPrisma().emailMessage.findFirstOrThrow({ where: { leagueId, templateKey: 'LEAGUE_JOIN_SUCCESS' }, select: { recipientEmail: true } }))
      .resolves.toEqual({ recipientEmail: joiner.user.email });
    await expect(welcomes(leagueId)).resolves.toBe(1);
  });

  it('LEAGUE_JOIN_SUCCESS_EMAIL [run-twice]: a join\'s welcome job run again sends the joiner no second welcome and writes nothing', async () => {
    const { leagueId, link, accept } = await leagueWithLink();
    expect((await accept()).statusCode).toBe(201);

    const copies = await expectJobQueuedAgainWritesNothing('LEAGUE_JOIN_SUCCESS_EMAIL', { payload: { path: ['leagueInvitationId'], equals: link.id } });

    expect(copies).toEqual([expect.objectContaining({ status: 'SUCCEEDED' })]);
    await expect(welcomes(leagueId)).resolves.toBe(1);
  });
});
