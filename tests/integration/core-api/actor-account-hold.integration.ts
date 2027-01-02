/**
 * Each write route's unit of work holds its signed-in actor's account row first (#3580). A write
 * sent with a deleted account's still-live access token answers 401 AUTH_ACCESS_TOKEN_INVALID and
 * writes nothing, instead of failing an insert that names the account with a 500. A write by an
 * account that exists sends one statement more, the hold, and is otherwise unchanged. The hold is
 * a key share, which other writes on the same row leave free, so two members removing each other
 * do not deadlock; an account deleting itself takes the delete's stronger lock from the start, so
 * two deletes of one account do not deadlock either. Through the real routes, against real Postgres.
 */
import { expect } from '@jest/globals';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { ErrorEnvelope, LeagueContextResponse, SquadListResponse, TeamOwnerInvitationResponse } from '@poolmaster/shared/dto';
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
  withoutJsonBodyHeaders,
} from '../helpers';
import { holdTransaction, waitUntilBlockedBy, waitUntilBlockedThrough } from '../contest-lock';
import { LOCK_LIMIT, recordStatements, statementParams, statementShape } from '../statement-log';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const statusAndCode = (answer: Response) =>
  `${String(answer.statusCode)}${answer.statusCode >= 400 ? ` ${answer.json<ErrorEnvelope>().error.code}` : ''}`;

const ACTOR_HOLD = 'SELECT id FROM "users" WHERE id = $?::uuid FOR KEY SHARE';

/** An account that has left ACTIVE, so it may delete itself (A9), signed in. */
async function leavingAccount(displayName: string) {
  const account = await createTestUser({ displayName });
  await getPrisma().user.update({ where: { id: account.user.id }, data: { status: 'INACTIVE' } });
  return account;
}

const deleteOwnAccount = (account: Awaited<ReturnType<typeof createTestUser>>) =>
  getApp().inject({ method: 'DELETE', url: `/api/v1/users/${account.user.id}`, headers: account.headers, payload: { email: account.user.email } });

describe('a write route holds its signed-in actor\'s account first', () => {
  it('answers 401 AUTH_ACCESS_TOKEN_INVALID to a write sent with a deleted account\'s live access token, and writes nothing', async () => {
    const account = await leavingAccount('Gone Account');
    expect(statusAndCode(await deleteOwnAccount(account))).toBe('200');

    const name = 'Gone Account League';
    const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: account.headers, payload: buildCreateLeaguePayload(name) });

    expect(statusAndCode(created)).toBe('401 AUTH_ACCESS_TOKEN_INVALID');
    await expect(getPrisma().league.count({ where: { name } })).resolves.toBe(0);
  });

  it('sends an existing account\'s write one statement more, the key-share hold on its own row right after the lock limit, and answers as before', async () => {
    const account = await createTestUser({ displayName: 'Held Account' });

    const { result: created, statements } = await recordStatements(() =>
      getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: account.headers, payload: buildCreateLeaguePayload('Held Account League') }));

    expect(statusAndCode(created)).toBe('201');
    const shapes = statements.map(({ sql }) => statementShape(sql));
    const limitAt = shapes.indexOf(LOCK_LIMIT);
    expect(limitAt).toBeGreaterThanOrEqual(0);
    expect(shapes[limitAt + 1]).toBe(ACTOR_HOLD);
    expect(statementParams(statements[limitAt + 1])).toEqual([account.user.id]);
    expect(shapes.filter((shape) => shape === ACTOR_HOLD)).toHaveLength(1);
  });

  it('lets two co-owners of one team remove each other at once without a deadlock: each answers as its own role allows, and neither answers 500', async () => {
    const commissioner = await createTestUser({ displayName: 'Mutual Commissioner' });
    const coOwner = await createTestUser({ displayName: 'Mutual CoOwner' });
    const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload('Mutual Removal League') });
    expect(created.statusCode).toBe(201);
    const leagueId = created.json<LeagueContextResponse>().league.id;
    const squads = await getApp().inject({ method: 'GET', url: API_ROUTES.squads.list(leagueId), headers: commissioner.headers });
    const squadId = squads.json<SquadListResponse>().squads[0].id;
    const invited = await getApp().inject({ method: 'POST', url: API_ROUTES.squads.createOwnerInvitation(leagueId, squadId), headers: commissioner.headers, payload: { email: coOwner.user.email } });
    const joined = await getApp().inject({ method: 'POST', url: '/api/v1/team-invitations/accept', headers: coOwner.headers, payload: { inviteCode: invited.json<TeamOwnerInvitationResponse>().invitation.inviteCode } });
    expect(joined.statusCode).toBe(201);
    await drainBackgroundJobs();

    // Both wait on the league's row, each already holding its own account, then go together.
    const holder = holdTransaction(getPrisma(), (tx) => tx.$queryRaw`SELECT id FROM "leagues" WHERE id = ${leagueId}::uuid FOR UPDATE`);
    const pid = await holder.ready;
    const removeCoOwner = getApp().inject({ method: 'DELETE', url: API_ROUTES.squads.removeMember(leagueId, squadId, coOwner.user.id), headers: withoutJsonBodyHeaders(commissioner.headers) });
    const removeCommissioner = getApp().inject({ method: 'DELETE', url: API_ROUTES.squads.removeMember(leagueId, squadId, commissioner.user.id), headers: withoutJsonBodyHeaders(coOwner.headers) });
    await waitUntilBlockedThrough(getPrisma(), pid, 2);
    await holder.release();
    const answers = await Promise.all([removeCoOwner, removeCommissioner]);

    expect(answers.map((answer) => answer.statusCode).filter((status) => status >= 500)).toEqual([]);
    expect(statusAndCode(answers[0])).toBe('200');
  });

  // Which of two deletes waiting on the same row goes first is Postgres's to pick, so each order is
  // set up by holding the leaving admin's account row: the delete that reaches it first holds the
  // active root admins' rows, and the other waits behind those.
  it('lets an inactive root admin delete itself behind another root admin\'s delete of it, with no deadlock: the admin\'s delete answers 200 and the self-delete 401 AUTH_ACCESS_TOKEN_INVALID', async () => {
    const admin = await createTestUser({ displayName: 'Deleting Admin', isRootAdmin: true });
    const leaving = await createTestUser({ displayName: 'Leaving Admin', isRootAdmin: true });
    await getPrisma().user.update({ where: { id: leaving.user.id }, data: { status: 'INACTIVE' } });
    const holder = holdTransaction(getPrisma(), (tx) => tx.$queryRaw`SELECT id FROM "users" WHERE id = ${leaving.user.id}::uuid FOR UPDATE`);
    const pid = await holder.ready;
    // The admin's delete takes the root admins' rows, then waits on the account.
    const byAdmin = getApp().inject({ method: 'DELETE', url: `/api/v1/users/${leaving.user.id}`, headers: admin.headers, payload: { email: leaving.user.email } });
    await waitUntilBlockedBy(getPrisma(), pid);
    // The self-delete waits on the root admins' rows, behind the admin's delete.
    const bySelf = deleteOwnAccount(leaving);
    await waitUntilBlockedThrough(getPrisma(), pid, 2);
    await holder.release();

    const answers = await Promise.all([byAdmin, bySelf]);

    expect(answers.map(statusAndCode)).toEqual(['200', '401 AUTH_ACCESS_TOKEN_INVALID']);
    await expect(getPrisma().user.count({ where: { id: leaving.user.id } })).resolves.toBe(0);
  });

  it('lets a root admin delete an inactive root admin behind that admin\'s own delete, with no deadlock: the self-delete answers 200 and the admin\'s delete 404 USER_NOT_FOUND, not that its status changed', async () => {
    const admin = await createTestUser({ displayName: 'Deleting Admin', isRootAdmin: true });
    const leaving = await createTestUser({ displayName: 'Leaving Admin', isRootAdmin: true });
    await getPrisma().user.update({ where: { id: leaving.user.id }, data: { status: 'INACTIVE' } });
    const holder = holdTransaction(getPrisma(), (tx) => tx.$queryRaw`SELECT id FROM "users" WHERE id = ${leaving.user.id}::uuid FOR UPDATE`);
    const pid = await holder.ready;
    // The self-delete takes the root admins' rows, then waits on its own account.
    const bySelf = deleteOwnAccount(leaving);
    await waitUntilBlockedBy(getPrisma(), pid);
    // The admin's delete waits on the root admins' rows, behind the self-delete.
    const byAdmin = getApp().inject({ method: 'DELETE', url: `/api/v1/users/${leaving.user.id}`, headers: admin.headers, payload: { email: leaving.user.email } });
    await waitUntilBlockedThrough(getPrisma(), pid, 2);
    await holder.release();

    const answers = await Promise.all([bySelf, byAdmin]);

    expect(answers.map(statusAndCode)).toEqual(['200', '404 USER_NOT_FOUND']);
    await expect(getPrisma().user.count({ where: { id: leaving.user.id } })).resolves.toBe(0);
  });

  it('deletes an account that sends its own delete twice at once: the first answers 200 and the second, behind it, 401 AUTH_ACCESS_TOKEN_INVALID, with no deadlock', async () => {
    const account = await leavingAccount('Twice Deleted');
    const holder = holdTransaction(getPrisma(), (tx) => tx.$queryRaw`SELECT id FROM "users" WHERE id = ${account.user.id}::uuid FOR UPDATE`);
    const pid = await holder.ready;
    const first = deleteOwnAccount(account);
    await waitUntilBlockedBy(getPrisma(), pid);
    const second = deleteOwnAccount(account);
    await waitUntilBlockedThrough(getPrisma(), pid, 2);
    await holder.release();

    const answers = await Promise.all([first, second]);

    expect(answers.map(statusAndCode)).toEqual(['200', '401 AUTH_ACCESS_TOKEN_INVALID']);
    await expect(getPrisma().user.count({ where: { id: account.user.id } })).resolves.toBe(0);
  });
});
