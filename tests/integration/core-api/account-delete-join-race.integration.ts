/**
 * An account delete never fails on a league join by that account (#3561). The delete takes the
 * account's row `FOR UPDATE` before it counts what the account still holds, so a join that
 * inserted first makes the delete wait and then count the new membership, and a delete that
 * locked first makes the join wait, then find the account gone and write nothing. Through the
 * real routes, against real Postgres.
 *
 * A join behind the delete answers 401 AUTH_ACCESS_TOKEN_INVALID, as any write sent with a deleted
 * account's still-live access token does (#3580).
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { ErrorEnvelope, LeagueContextResponse } from '@poolmaster/shared/dto';
import type { Response } from 'light-my-request';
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
import { holdTransaction, waitUntilBlockedBy, waitUntilBlockedThrough } from '../contest-lock';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const statusAndCode = (answer: Response) =>
  `${String(answer.statusCode)}${answer.statusCode >= 400 ? ` ${answer.json<ErrorEnvelope>().error.code}` : ''}`;

/** A league with a join link, and an account that has left ACTIVE, so it may be deleted. */
async function leagueAndLeavingAccount(name: string) {
  const commissioner = await createTestUser({ displayName: `${name} Commissioner` });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload(name) });
  expect(created.statusCode).toBe(201);
  const leagueId = created.json<LeagueContextResponse>().league.id;
  const link = await getPrisma().leagueInvitation.create({
    data: { leagueId, inviteCode: `DROP${randomUUID().replace(/-/g, '').slice(0, 12)}`, inviteType: 'LINK', maxUses: 0, invitedBy: commissioner.user.id, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  const account = await createTestUser({ displayName: `${name} Account` });
  // Inactive: an account may still sign in to come back or to delete itself (A9).
  await getPrisma().user.update({ where: { id: account.user.id }, data: { status: 'INACTIVE' } });
  await drainBackgroundJobs();
  return { leagueId, account, inviteCode: link.inviteCode };
}

/**
 * The account joining the league and deleting itself, both waiting on its user row; `first` waits
 * first, so it goes first once the row is let go.
 */
async function joinAndDelete(name: string, first: 'JOIN' | 'DELETE') {
  const { leagueId, account, inviteCode } = await leagueAndLeavingAccount(name);
  const holder = holdTransaction(getPrisma(), (tx) => tx.$queryRaw`SELECT id FROM "users" WHERE id = ${account.user.id}::uuid FOR UPDATE`);
  const pid = await holder.ready;
  const sendJoin = () => getApp().inject({ method: 'POST', url: API_ROUTES.invitations.accept, headers: account.headers, payload: { inviteCode } });
  const sendDelete = () => getApp().inject({ method: 'DELETE', url: `/api/v1/users/${account.user.id}`, headers: account.headers, payload: { email: account.user.email } });

  const firstAnswer = first === 'JOIN' ? sendJoin() : sendDelete();
  // Fails unless the first request waits on the held row.
  await waitUntilBlockedBy(getPrisma(), pid);
  const secondAnswer = first === 'JOIN' ? sendDelete() : sendJoin();
  await waitUntilBlockedThrough(getPrisma(), pid, 2);
  await holder.release();
  const [one, two] = await Promise.all([firstAnswer, secondAnswer]);
  return { leagueId, account, joined: first === 'JOIN' ? one : two, deleted: first === 'JOIN' ? two : one };
}

describe('an account delete never fails on a join by that account', () => {
  it('refuses the delete with 409 ACCOUNT_DELETE_DEPENDENCIES_EXIST when the join took the account first, keeping the account and its new membership', async () => {
    const { leagueId, account, joined, deleted } = await joinAndDelete('Join Then Delete', 'JOIN');

    expect(statusAndCode(joined)).toBe('201');
    expect(statusAndCode(deleted)).toBe('409 ACCOUNT_DELETE_DEPENDENCIES_EXIST');
    await expect(getPrisma().leagueMembership.count({ where: { leagueId, userId: account.user.id } })).resolves.toBe(1);
  });

  it('deletes the account when the delete took it first, and the join behind it answers 401 AUTH_ACCESS_TOKEN_INVALID and writes no membership', async () => {
    const { leagueId, account, joined, deleted } = await joinAndDelete('Delete Then Join', 'DELETE');

    expect(statusAndCode(deleted)).toBe('200');
    expect(statusAndCode(joined)).toBe('401 AUTH_ACCESS_TOKEN_INVALID');
    await expect(getPrisma().user.count({ where: { id: account.user.id } })).resolves.toBe(0);
    await expect(getPrisma().leagueMembership.count({ where: { leagueId } })).resolves.toBe(1);
  });
});
