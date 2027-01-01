/**
 * An email a write request sends is never written inside its unit of work behind a catch (#3646):
 * on Postgres a refused outbox write aborts the transaction, so a caught failure answers success
 * for a change that never committed. A league join's welcome is a job of its own, queued with the
 * join, so the join commits and the job sends it; a co-owner invitation's email and the password
 * changed email are the change's own, so a refused write refuses the change. Through the real
 * routes, against real Postgres.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { zFindingsListResponse } from '@poolmaster/contract/sdk/schemas';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { BackgroundJobType, JobErrorType } from '@poolmaster/shared/domain';
import type { ErrorEnvelope, LeagueContextResponse, SquadListResponse } from '@poolmaster/shared/dto';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  drainBackgroundJobs,
  getApp,
  getAppPrisma,
  getPrisma,
  holdingBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { failedJob, systemJobRequests } from '../../support/failed-jobs';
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

    // The jobs are held until the drain, so the app's own runner cannot send the welcome before it is counted.
    await holdingBackgroundJobs(async () => {
      // A real write failure inside the join's transaction: the outbox refuses the welcome only.
      const joined = await whileTableRefuses(getPrisma(), 'email_messages', 'INSERT', accept, "NEW.template_key = 'LEAGUE_JOIN_SUCCESS'");

      expect(joined.statusCode).toBe(201);
      await expect(getPrisma().leagueMembership.count({ where: { leagueId, userId: joiner.user.id, status: 'ACTIVE' } })).resolves.toBe(1);
      await expect(welcomes(leagueId)).resolves.toBe(0);
    });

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

  it('shows a welcome that failed for good as an open Findings row a root admin can run again, and sends the welcome and drops the row once it is, since no later run sends it', async () => {
    const { leagueId, link, joiner, accept } = await leagueWithLink();
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const rowOf = async (jobId: string) => {
      const findings = await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/findings', headers: rootAdmin.headers });
      expect(findings.statusCode).toBe(200);
      return zFindingsListResponse.parse(findings.json()).rows.find((row) => row.failedJob?.id === jobId);
    };

    const failed = await holdingBackgroundJobs(async () => {
      expect((await accept()).statusCode).toBe(201);
      // The join's own job is replaced by the same job as the runner leaves it once it has failed for good.
      await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.LEAGUE_JOIN_SUCCESS_EMAIL, payload: { path: ['leagueInvitationId'], equals: link.id } } });
      const welcome = systemJobRequests(getAppPrisma()).request(BackgroundJobType.LEAGUE_JOIN_SUCCESS_EMAIL, { leagueInvitationId: link.id, userId: joiner.user.id }, { dedupeKey: null });
      return failedJob(getAppPrisma(), welcome, JobErrorType.BAD_DATA);
    });

    expect(await rowOf(failed)).toMatchObject({ severity: 'ERROR', needsAction: true, failedJob: { canRetry: true } });
    await expect(welcomes(leagueId)).resolves.toBe(0);

    const retried = await getApp().inject({ method: 'POST', url: `/api/v1/activity/jobs/${failed}/retry`, headers: rootAdmin.headers, payload: {} });
    expect(retried.statusCode).toBe(200);
    await drainBackgroundJobs();

    await expect(welcomes(leagueId)).resolves.toBe(1);
    expect(await rowOf(failed)).toBeUndefined();
  });
});

describe('an email that is the change\'s own', () => {
  it('refuses a co-owner invitation whose email write the database refuses with a server error, saving no invitation, so the inviter knows to try again', async () => {
    const commissioner = await createTestUser({ displayName: 'Invite Commissioner' });
    const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload('Invite League') });
    expect(created.statusCode).toBe(201);
    const leagueId = created.json<LeagueContextResponse>().league.id;
    const squads = await getApp().inject({ method: 'GET', url: API_ROUTES.squads.list(leagueId), headers: commissioner.headers });
    const squadId = squads.json<SquadListResponse>().squads[0].id;
    const email = `refused-${randomUUID().slice(0, 8)}@integration.test`;

    const invited = await whileTableRefuses(getPrisma(), 'email_messages', 'INSERT', () =>
      getApp().inject({ method: 'POST', url: API_ROUTES.squads.createOwnerInvitation(leagueId, squadId), headers: commissioner.headers, payload: { email } }), "NEW.template_key = 'SQUAD_OWNER_INVITE'");

    expect(invited.statusCode).toBe(500);
    await expect(getPrisma().squadOwnerInvitation.count({ where: { leagueId, email } })).resolves.toBe(0);
  });

  it('refuses a password change whose changed email write the database refuses with a server error, leaving the old password in place', async () => {
    const user = await createTestUser({ displayName: 'Password Changer' });
    const change = () => getApp().inject({
      method: 'POST',
      url: API_ROUTES.users.password('me'),
      headers: user.headers,
      payload: { currentPassword: 'TestPass123', newPassword: 'UpdatedPassword123!' },
    });

    const refused = await whileTableRefuses(getPrisma(), 'email_messages', 'INSERT', change, "NEW.template_key = 'PASSWORD_CHANGED'");

    expect(refused.statusCode).toBe(500);
    expect(refused.json<ErrorEnvelope>().error).toBeDefined();
    const retried = await change();
    expect(retried.statusCode).toBe(200);
  });
});
