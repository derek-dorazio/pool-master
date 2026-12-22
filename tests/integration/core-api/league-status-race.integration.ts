/**
 * A league's status moves by a guarded move only from the status it starts from, and its delete
 * reads the status behind the league's row lock (#3024). So two inactivations at once let one
 * through and answer the other as already inactive, and a delete and an activation at once never
 * delete a league whose activation answered 200. Through the real routes, against real Postgres.
 *
 * Each test holds the league's row from a connection of its own, as another writer would, sends
 * the requests, waits until Postgres reports them blocked behind the holder (in the order the test
 * names), and only then releases, so each has made every read it makes before the lock.
 */
import { expect } from '@jest/globals';
import { LeagueStatus } from '@poolmaster/shared/domain';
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
  withoutJsonBodyHeaders,
  type TestUserResult,
} from '../helpers';
import { holdTransaction } from '../contest-lock';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const inactivate = (user: TestUserResult, leagueId: string) =>
  getApp().inject({ method: 'POST', url: `/api/v1/leagues/${leagueId}/inactivate`, headers: withoutJsonBodyHeaders(user.headers) });

const activate = (user: TestUserResult, leagueId: string) =>
  getApp().inject({ method: 'POST', url: `/api/v1/leagues/${leagueId}/activate`, headers: withoutJsonBodyHeaders(user.headers) });

const deleteLeague = (user: TestUserResult, leagueId: string, leagueCode: string) =>
  getApp().inject({ method: 'DELETE', url: `/api/v1/leagues/${leagueId}`, headers: user.headers, payload: { leagueCode } });

/** A league its commissioner created, ACTIVE. */
async function league(name: string) {
  const commissioner = await createTestUser({ displayName: `${name} Commissioner` });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload(name) });
  expect(created.statusCode).toBe(201);
  const { id, leagueCode } = created.json<LeagueContextResponse>().league;
  return { commissioner, leagueId: id, leagueCode };
}

/** Waits until `count` sessions are blocked behind the holder's transaction, directly or behind one another. */
async function waitUntilBlocked(holderPid: number, count: number): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const [{ waiting }] = await getPrisma().$queryRaw<[{ waiting: bigint }]>`
      WITH RECURSIVE blocked(pid) AS (
        SELECT pid FROM pg_stat_activity WHERE ${holderPid}::int = ANY(pg_blocking_pids(pid))
        UNION
        SELECT a.pid FROM pg_stat_activity a JOIN blocked b ON b.pid = ANY(pg_blocking_pids(a.pid))
      )
      SELECT count(*)::bigint AS waiting FROM blocked`;
    if (waiting >= BigInt(count)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Fewer than ${String(count)} sessions waited on the lock held by backend ${String(holderPid)}`);
}

/** Sends `first`, then `second` once `first` waits on the held league row; releases once both wait; answers both. */
async function inTurn(leagueId: string, first: () => Promise<Response>, second: () => Promise<Response>): Promise<[Response, Response]> {
  const holder = holdTransaction(getPrisma(), (tx) => tx.$queryRaw`SELECT id FROM "leagues" WHERE id = ${leagueId}::uuid FOR UPDATE`);
  const pid = await holder.ready;
  const firstAnswer = first();
  await waitUntilBlocked(pid, 1);
  const secondAnswer = second();
  await waitUntilBlocked(pid, 2);
  await holder.release();
  return Promise.all([firstAnswer, secondAnswer]);
}

const statusAndCode = (answer: Response) =>
  `${String(answer.statusCode)}${answer.statusCode >= 400 ? ` ${answer.json<ErrorEnvelope>().error.code}` : ''}`;

const leagueStatusOf = async (leagueId: string) =>
  (await getPrisma().league.findUnique({ where: { id: leagueId }, select: { status: true } }))?.status ?? null;

describe('a league\'s status moves once, and only an inactive league is deleted', () => {
  it('lets one of two inactivations through and answers the other 400 LEAGUE_ALREADY_INACTIVE', async () => {
    const { commissioner, leagueId } = await league('Twice Inactivated');

    const answers = await inTurn(leagueId, () => inactivate(commissioner, leagueId), () => inactivate(commissioner, leagueId));

    expect(answers.map(statusAndCode)).toEqual(['200', '400 LEAGUE_ALREADY_INACTIVE']);
    await expect(leagueStatusOf(leagueId)).resolves.toBe(LeagueStatus.INACTIVE);
  });

  it('refuses to delete a league activated at the same moment, first, with 400 LEAGUE_DELETE_REQUIRES_INACTIVE, keeping it active', async () => {
    const { commissioner, leagueId, leagueCode } = await league('Activated Then Deleted');
    expect((await inactivate(commissioner, leagueId)).statusCode).toBe(200);

    const [activated, deleted] = await inTurn(leagueId, () => activate(commissioner, leagueId), () => deleteLeague(commissioner, leagueId, leagueCode));

    expect([statusAndCode(activated), statusAndCode(deleted)]).toEqual(['200', '400 LEAGUE_DELETE_REQUIRES_INACTIVE']);
    await expect(leagueStatusOf(leagueId)).resolves.toBe(LeagueStatus.ACTIVE);
  });

  it('answers an activation 404 LEAGUE_NOT_FOUND when the league it waited on was deleted first', async () => {
    const { commissioner, leagueId, leagueCode } = await league('Deleted Then Activated');
    expect((await inactivate(commissioner, leagueId)).statusCode).toBe(200);

    const [deleted, activated] = await inTurn(leagueId, () => deleteLeague(commissioner, leagueId, leagueCode), () => activate(commissioner, leagueId));

    expect([statusAndCode(deleted), statusAndCode(activated)]).toEqual(['200', '404 LEAGUE_NOT_FOUND']);
    await expect(leagueStatusOf(leagueId)).resolves.toBeNull();
  });
});
