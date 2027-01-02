/**
 * An active seat is only ever on an active team (#3024). Every write to a team's seats, its status
 * or its row takes the team's row lock first, in the adapter that writes, so a team's last owner
 * leaving and a former owner coming back, an owner seated as a commissioner ends the team, or a
 * team deleted as an owner returns, take turns on the team and the second decides on what the
 * first committed. Through the real routes, against real Postgres.
 *
 * Each test holds a row from a connection of its own, as another writer would, sends both
 * requests, waits until Postgres reports both blocked behind the holder, and only then releases,
 * so both have made every read they make before the lock.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { ErrorEnvelope, LeagueContextResponse, TeamOwnerInvitationResponse } from '@poolmaster/shared/dto';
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
  type TestUserResult,
} from '../helpers';
import { holdTransaction } from '../contest-lock';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const squadsUrl = (leagueId: string) => `/api/v1/leagues/${leagueId}/squads`;

const accept = (user: TestUserResult, inviteCode: string, teamName?: string) =>
  getApp().inject({ method: 'POST', url: API_ROUTES.invitations.accept, headers: user.headers, payload: { inviteCode, ...(teamName ? { teamName } : {}) } });

const leave = (user: TestUserResult, leagueId: string) =>
  getApp().inject({ method: 'DELETE', url: API_ROUTES.leagues.leave(leagueId), headers: withoutJsonBodyHeaders(user.headers) });

const inviteOwner = (user: TestUserResult, leagueId: string, squadId: string, email: string) =>
  getApp().inject({ method: 'POST', url: `${squadsUrl(leagueId)}/${squadId}/owner-invitations`, headers: user.headers, payload: { email } });

const acceptAsOwner = (user: TestUserResult, inviteCode: string) =>
  getApp().inject({ method: 'POST', url: '/api/v1/team-invitations/accept', headers: user.headers, payload: { inviteCode } });

/** Invites `invitee` onto the team; answers the code their emailed link carries. */
async function ownerInviteCode(inviter: TestUserResult, leagueId: string, squadId: string, invitee: TestUserResult): Promise<string> {
  const invited = await inviteOwner(inviter, leagueId, squadId, invitee.user.email);
  expect(invited.statusCode).toBe(201);
  return invited.json<TeamOwnerInvitationResponse>().invitation.inviteCode;
}

/**
 * A league run by its commissioner, with a join link, and team S: U1 joined by the link and owns
 * it, and U2, invited onto it as a co-owner, has left the league again, so S is active for U1
 * alone and U2's seat on it is INACTIVE.
 */
async function teamWithFormerCoOwner(name: string) {
  const commissioner = await createTestUser({ displayName: `${name} Commissioner` });
  const u1 = await createTestUser({ displayName: `${name} First` });
  const u2 = await createTestUser({ displayName: `${name} Second` });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload(name) });
  expect(created.statusCode).toBe(201);
  const leagueId = created.json<LeagueContextResponse>().league.id;
  const link = await getPrisma().leagueInvitation.create({
    data: { leagueId, inviteCode: `RACE${randomUUID().replace(/-/g, '').slice(0, 12)}`, inviteType: 'LINK', maxUses: 0, invitedBy: commissioner.user.id, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  expect((await accept(u1, link.inviteCode)).statusCode).toBe(201);
  const { squadId } = await getPrisma().squadMembership.findFirstOrThrow({ where: { leagueId, userId: u1.user.id } });
  expect((await acceptAsOwner(u2, await ownerInviteCode(u1, leagueId, squadId, u2))).statusCode).toBe(201);
  expect((await leave(u2, leagueId)).statusCode).toBe(200);
  // The joins' at-once emails are jobs (#3446) whose outbox rows take a key-share lock on the
  // league: run them now, so none is still waiting behind a test's held league row and counted
  // as one of the writers it waits for.
  await drainBackgroundJobs();
  return { commissioner, u1, u2, leagueId, squadId, inviteCode: link.inviteCode };
}

/** Holds the row `lock` names from a connection of its own until `release`. */
function holdRow(lock: (tx: Parameters<Parameters<typeof holdTransaction>[1]>[0]) => Promise<unknown>) {
  return holdTransaction(getPrisma(), lock);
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

/** Every ACTIVE seat in the league that sits on a team that is not active: the invariant says none. */
async function activeSeatsOnInactiveTeams(leagueId: string): Promise<number> {
  const [{ broken }] = await getPrisma().$queryRaw<[{ broken: bigint }]>`
    SELECT count(*)::bigint AS broken FROM "squad_memberships" m JOIN "squads" s ON s.id = m.squad_id
    WHERE m.league_id = ${leagueId}::uuid AND m.status = 'ACTIVE' AND s.status <> 'ACTIVE'`;
  return Number(broken);
}

const squadStatusOf = async (squadId: string) =>
  (await getPrisma().squad.findUnique({ where: { id: squadId }, select: { status: true } }))?.status ?? null;

const statusAndCode = (answer: Response) =>
  `${String(answer.statusCode)}${answer.statusCode >= 400 ? ` ${answer.json<ErrorEnvelope>().error.code}` : ''}`;

describe('an active seat is only ever on an active team', () => {
  it('keeps the team active when its last owner leaves as a former owner rejoins', async () => {
    const { u1, u2, leagueId, squadId, inviteCode } = await teamWithFormerCoOwner('Last Owner Race');
    const holder = holdRow((tx) => tx.$queryRaw`SELECT id FROM "squads" WHERE id = ${squadId}::uuid FOR UPDATE`);
    const pid = await holder.ready;

    // The rejoin names the team anew, so it writes the team's row on main as well as on the branch.
    const answers = Promise.all([leave(u1, leagueId), accept(u2, inviteCode, 'Back Again')]);
    await waitUntilBlocked(pid, 2);
    await holder.release();
    const [left, rejoined] = await answers;

    expect([left.statusCode, rejoined.statusCode]).toEqual([200, 201]);
    await expect(activeSeatsOnInactiveTeams(leagueId)).resolves.toBe(0);
    await expect(squadStatusOf(squadId)).resolves.toBe('ACTIVE');
    await expect(getPrisma().squadMembership.findMany({ where: { squadId, status: 'ACTIVE' }, select: { userId: true } }))
      .resolves.toEqual([{ userId: u2.user.id }]);
  });

  /**
   * A commissioner's inactivate and another write on the same team, both waiting on the league's
   * row; `first` waits first, so it takes the row first.
   */
  async function inactivateAnd(other: (team: { u1: TestUserResult; leagueId: string; squadId: string; invitee: TestUserResult }) => Promise<() => Promise<Response>>, name: string, first: 'INACTIVATE' | 'OTHER') {
    const { commissioner, u1, leagueId, squadId } = await teamWithFormerCoOwner(name);
    const invitee = await createTestUser({ displayName: `${name} Invitee` });
    const send = await other({ u1, leagueId, squadId, invitee });
    // Both take the league's row lock first; holding it lets each make its reads before it.
    const holder = holdRow((tx) => tx.$queryRaw`SELECT id FROM "leagues" WHERE id = ${leagueId}::uuid FOR UPDATE`);
    const pid = await holder.ready;
    const inactivate = () => getApp().inject({ method: 'POST', url: `${squadsUrl(leagueId)}/${squadId}/inactivate`, headers: withoutJsonBodyHeaders(commissioner.headers) });

    const firstAnswer = first === 'INACTIVATE' ? inactivate() : send();
    await waitUntilBlocked(pid, 1);
    const secondAnswer = first === 'INACTIVATE' ? send() : inactivate();
    await waitUntilBlocked(pid, 2);
    await holder.release();
    const [one, two] = await Promise.all([firstAnswer, secondAnswer]);
    return { leagueId, squadId, invitee, inactivated: first === 'INACTIVATE' ? one : two, answer: first === 'INACTIVATE' ? two : one };
  }

  const inactivateAndAccept = (name: string, first: 'INACTIVATE' | 'OTHER') => inactivateAnd(async ({ u1, leagueId, squadId, invitee }) => {
    const ownerCode = await ownerInviteCode(u1, leagueId, squadId, invitee);
    return () => acceptAsOwner(invitee, ownerCode);
  }, name, first);

  const inactivateAndInvite = (name: string, first: 'INACTIVATE' | 'OTHER') => inactivateAnd(
    ({ u1, leagueId, squadId, invitee }) => Promise.resolve(() => inviteOwner(u1, leagueId, squadId, invitee.user.email)), name, first);

  it('refuses a co-owner invitation with 409 SQUAD_INACTIVE, writing no invitation and no email, when a commissioner inactivated the team while it waited', async () => {
    const { leagueId, inactivated, answer, invitee } = await inactivateAndInvite('Inactivate Then Invite', 'INACTIVATE');

    expect(inactivated.statusCode).toBe(200);
    expect(statusAndCode(answer)).toBe('409 SQUAD_INACTIVE');
    await expect(getPrisma().squadOwnerInvitation.count({ where: { leagueId, email: invitee.user.email } })).resolves.toBe(0);
    await expect(getPrisma().emailMessage.count({ where: { leagueId, recipientEmail: invitee.user.email } })).resolves.toBe(0);
  });

  it('revokes a co-owner invitation sent just before a commissioner inactivates the team', async () => {
    const { leagueId, inactivated, answer, invitee } = await inactivateAndInvite('Invite Then Inactivate', 'OTHER');

    expect([answer.statusCode, inactivated.statusCode]).toEqual([201, 200]);
    await expect(getPrisma().squadOwnerInvitation.findMany({ where: { leagueId, email: invitee.user.email }, select: { status: true } })).resolves.toEqual([{ status: 'REVOKED' }]);
  });

  it('refuses an invited co-owner\'s accept with SQUAD_OWNER_INVITATION_REVOKED, seating nobody, when a commissioner inactivated the team first', async () => {
    const { leagueId, squadId, inactivated, answer: accepted } = await inactivateAndAccept('Inactivate Then Accept', 'INACTIVATE');

    expect(inactivated.statusCode).toBe(200);
    expect(statusAndCode(accepted)).toBe('400 SQUAD_OWNER_INVITATION_REVOKED');
    await expect(activeSeatsOnInactiveTeams(leagueId)).resolves.toBe(0);
    await expect(squadStatusOf(squadId)).resolves.toBe('INACTIVE');
    await expect(getPrisma().squadMembership.count({ where: { squadId, status: 'ACTIVE' } })).resolves.toBe(0);
  });

  it('ends the seat of a co-owner seated just before a commissioner inactivates the team, with every other owner\'s', async () => {
    const { leagueId, squadId, inactivated, answer: accepted } = await inactivateAndAccept('Accept Then Inactivate', 'OTHER');

    expect(statusAndCode(accepted)).toBe('201');
    expect(inactivated.statusCode).toBe(200);
    await expect(activeSeatsOnInactiveTeams(leagueId)).resolves.toBe(0);
    await expect(squadStatusOf(squadId)).resolves.toBe('INACTIVE');
    await expect(getPrisma().squadMembership.count({ where: { squadId, status: 'ACTIVE' } })).resolves.toBe(0);
  });

  it('refuses to delete a team that an owner was just seated on', async () => {
    const { u1, u2, leagueId, squadId, inviteCode } = await teamWithFormerCoOwner('Delete Rejoin Race');
    const rootAdmin = await createTestUser({ displayName: 'Delete Rejoin Race Root Admin', isRootAdmin: true });
    expect((await leave(u1, leagueId)).statusCode).toBe(200);
    await expect(squadStatusOf(squadId)).resolves.toBe('INACTIVE');
    const holder = holdRow((tx) => tx.$queryRaw`SELECT id FROM "squads" WHERE id = ${squadId}::uuid FOR UPDATE`);
    const pid = await holder.ready;

    // The rejoin waits first, so it takes the team's row before the delete does.
    const rejoin = accept(u2, inviteCode);
    await waitUntilBlocked(pid, 1);
    const deletion = getApp().inject({ method: 'DELETE', url: `${squadsUrl(leagueId)}/${squadId}`, headers: withoutJsonBodyHeaders(rootAdmin.headers) });
    await waitUntilBlocked(pid, 2);
    await holder.release();
    const [rejoined, deleted] = await Promise.all([rejoin, deletion]);

    expect(rejoined.statusCode).toBe(201);
    expect(statusAndCode(deleted)).toBe('409 SQUAD_DELETE_REQUIRES_INACTIVE');
    await expect(squadStatusOf(squadId)).resolves.toBe('ACTIVE');
    await expect(getPrisma().squadMembership.findMany({ where: { squadId, status: 'ACTIVE' }, select: { userId: true } }))
      .resolves.toEqual([{ userId: u2.user.id }]);
  });
});
