/**
 * Which writers of a team wait for which (#3552). A team's seat writers and status moves take the
 * team's row `FOR NO KEY UPDATE`, which changes no key of the team: they take turns with each other
 * and with the team's delete, but not with the key-share locks a new contest entry or a contest's
 * settlement holds on the team for its whole unit of work (#3532, #3547). Only the delete, which
 * must stop new rows naming the team, takes `FOR UPDATE`. Through the real routes, against real
 * Postgres: each test holds the team's row from a connection of its own, as a settle or a seat
 * write would.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { LeagueContextResponse, TeamOwnerInvitationResponse } from '@poolmaster/shared/dto';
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
import { holdTransaction, waitUntilBlockedThrough } from '../contest-lock';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const squadsUrl = (leagueId: string) => `/api/v1/leagues/${leagueId}/squads`;

const accept = (user: TestUserResult, inviteCode: string) =>
  getApp().inject({ method: 'POST', url: API_ROUTES.invitations.accept, headers: user.headers, payload: { inviteCode } });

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
    data: { leagueId, inviteCode: `LOCK${randomUUID().replace(/-/g, '').slice(0, 12)}`, inviteType: 'LINK', maxUses: 0, invitedBy: commissioner.user.id, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  expect((await accept(u1, link.inviteCode)).statusCode).toBe(201);
  const { squadId } = await getPrisma().squadMembership.findFirstOrThrow({ where: { leagueId, userId: u1.user.id } });
  expect((await acceptAsOwner(u2, await ownerInviteCode(u1, leagueId, squadId, u2))).statusCode).toBe(201);
  expect((await leave(u2, leagueId)).statusCode).toBe(200);
  // The joins' at-once emails are jobs (#3446) whose outbox rows take a key-share lock on the
  // league: run them now, so none is still running while a test counts the sessions it blocks.
  await drainBackgroundJobs();
  return { commissioner, u1, u2, leagueId, squadId, inviteCode: link.inviteCode };
}

/** Holds the team's row from a connection of its own, at `strength`, until `release`. */
function holdTeam(squadId: string, strength: 'KEY SHARE' | 'NO KEY UPDATE') {
  return holdTransaction(getPrisma(), (tx) => strength === 'KEY SHARE'
    ? tx.$queryRaw`SELECT id FROM "squads" WHERE id = ${squadId}::uuid FOR KEY SHARE`
    : tx.$queryRaw`SELECT id FROM "squads" WHERE id = ${squadId}::uuid FOR NO KEY UPDATE`);
}

const squadStatusOf = async (squadId: string) =>
  (await getPrisma().squad.findUnique({ where: { id: squadId }, select: { status: true } }))?.status ?? null;

describe('a team held by a settle or a new entry (key share)', () => {
  it('lets an owner rejoin, an owner leave, a co-owner be seated and a commissioner inactivate the team without waiting for the settle', async () => {
    const { commissioner, u1, u2, leagueId, squadId, inviteCode } = await teamWithFormerCoOwner('Key Share Seats');
    const invitee = await createTestUser({ displayName: 'Key Share Seats Invitee' });
    const ownerCode = await ownerInviteCode(u1, leagueId, squadId, invitee);
    const settle = holdTeam(squadId, 'KEY SHARE');
    await settle.ready;

    // Each answers while the settle still holds the team; one that waited would answer BUSY_TRY_AGAIN.
    expect((await accept(u2, inviteCode)).statusCode).toBe(201);
    expect((await leave(u1, leagueId)).statusCode).toBe(200);
    expect((await acceptAsOwner(invitee, ownerCode)).statusCode).toBe(201);
    const inactivated = await getApp().inject({ method: 'POST', url: `${squadsUrl(leagueId)}/${squadId}/inactivate`, headers: withoutJsonBodyHeaders(commissioner.headers) });
    expect(inactivated.statusCode).toBe(200);
    await settle.release();

    await expect(squadStatusOf(squadId)).resolves.toBe('INACTIVE');
    await expect(getPrisma().squadMembership.count({ where: { squadId, status: 'ACTIVE' } })).resolves.toBe(0);
  });

  it('makes the team delete wait for the settle, then delete the team', async () => {
    const { u1, leagueId, squadId } = await teamWithFormerCoOwner('Key Share Delete');
    const rootAdmin = await createTestUser({ displayName: 'Key Share Delete Root Admin', isRootAdmin: true });
    expect((await leave(u1, leagueId)).statusCode).toBe(200);
    const settle = holdTeam(squadId, 'KEY SHARE');
    const pid = await settle.ready;

    const deletion = getApp().inject({ method: 'DELETE', url: `${squadsUrl(leagueId)}/${squadId}`, headers: withoutJsonBodyHeaders(rootAdmin.headers) });
    await waitUntilBlockedThrough(getPrisma(), pid, 1);
    await settle.release();

    expect((await deletion).statusCode).toBe(200);
    await expect(squadStatusOf(squadId)).resolves.toBeNull();
  });
});

describe('a team held by a seat write (no key update)', () => {
  it('makes an owner leaving (a seat end and a status move) and a former owner rejoining wait for the seat write, then both land', async () => {
    const { u1, u2, leagueId, squadId, inviteCode } = await teamWithFormerCoOwner('Seat Write Turns');
    const seatWrite = holdTeam(squadId, 'NO KEY UPDATE');
    const pid = await seatWrite.ready;

    const answers = Promise.all([leave(u1, leagueId), accept(u2, inviteCode)]);
    await waitUntilBlockedThrough(getPrisma(), pid, 2);
    await seatWrite.release();
    const [left, rejoined] = await answers;

    expect([left.statusCode, rejoined.statusCode]).toEqual([200, 201]);
    await expect(getPrisma().squadMembership.findMany({ where: { squadId, status: 'ACTIVE' }, select: { userId: true } }))
      .resolves.toEqual([{ userId: u2.user.id }]);
    await expect(squadStatusOf(squadId)).resolves.toBe('ACTIVE');
  });

  it('makes the team delete wait for the seat write, then delete the team', async () => {
    const { u1, leagueId, squadId } = await teamWithFormerCoOwner('Seat Write Delete');
    const rootAdmin = await createTestUser({ displayName: 'Seat Write Delete Root Admin', isRootAdmin: true });
    expect((await leave(u1, leagueId)).statusCode).toBe(200);
    const seatWrite = holdTeam(squadId, 'NO KEY UPDATE');
    const pid = await seatWrite.ready;

    const deletion = getApp().inject({ method: 'DELETE', url: `${squadsUrl(leagueId)}/${squadId}`, headers: withoutJsonBodyHeaders(rootAdmin.headers) });
    await waitUntilBlockedThrough(getPrisma(), pid, 1);
    await seatWrite.release();

    expect((await deletion).statusCode).toBe(200);
    await expect(squadStatusOf(squadId)).resolves.toBeNull();
  });
});
