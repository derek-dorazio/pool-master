/**
 * A league membership never ends while a seat is taken for that member (#3503). Every league
 * membership write takes the league's membership lock in the adapter that writes, and adding a
 * team owner reads the target's membership behind that lock, fresh, so a member leaving and an
 * owner being added take turns on the league and the second decides on what the first committed:
 * no ACTIVE seat belongs to an INACTIVE league membership, and no ACTIVE league membership lacks
 * an ACTIVE seat. Through the real routes, against real Postgres, and across two API tasks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { ErrorEnvelope, LeagueContextResponse } from '@poolmaster/shared/dto';
import type { Response } from 'light-my-request';
import {
  PrismaLeagueMembershipRepository,
  PrismaMembershipTransaction,
  PrismaSquadMembershipRepository,
  PrismaSquadRepository,
  PrismaUserRepository,
} from '../../../packages/core-api/src/adapters';
import { LeagueMembershipCache } from '../../../packages/core-api/src/core/league-membership-cache';
import { runWithReadMemo } from '../../../packages/core-api/src/core/request-read-memo';
import { SquadService } from '../../../packages/core-api/src/modules/squads/service';
import {
  asWriteRoute,
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  drainBackgroundJobs,
  getApp,
  getAppPrisma,
  getPrisma,
  integrationAdapters,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
  type TestUserResult,
} from '../helpers';
import { holdTransaction, waitUntilBlockedBy, waitUntilBlockedThrough } from '../contest-lock';
import { findInvariantViolations } from '../membership-invariant';
import { rowLocksOver } from '../../support/lock-code';
import { commissionerActor } from '../../support/squad-actors';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const squadsUrl = (leagueId: string) => `/api/v1/leagues/${leagueId}/squads`;

const leave = (user: TestUserResult, leagueId: string) =>
  getApp().inject({ method: 'DELETE', url: API_ROUTES.leagues.leave(leagueId), headers: withoutJsonBodyHeaders(user.headers) });

const addOwner = (actor: TestUserResult, leagueId: string, squadId: string, userId: string) =>
  getApp().inject({ method: 'POST', url: `${squadsUrl(leagueId)}/${squadId}/members`, headers: actor.headers, payload: { userId } });

const promote = (actor: TestUserResult, leagueId: string, userId: string) =>
  getApp().inject({ method: 'PUT', url: `/api/v1/leagues/${leagueId}/members/${userId}/role`, headers: actor.headers, payload: { role: 'COMMISSIONER' } });

const statusAndCode = (answer: Response) =>
  `${String(answer.statusCode)}${answer.statusCode >= 400 ? ` ${answer.json<ErrorEnvelope>().error.code}` : ''}`;

/** A league run by its commissioner, and M, who joined by a link and owns team S alone. */
async function leagueWithMember(name: string) {
  const commissioner = await createTestUser({ displayName: `${name} Commissioner` });
  const member = await createTestUser({ displayName: `${name} Member` });
  const created = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload(name) });
  expect(created.statusCode).toBe(201);
  const leagueId = created.json<LeagueContextResponse>().league.id;
  const link = await getPrisma().leagueInvitation.create({
    data: { leagueId, inviteCode: `LOCK${randomUUID().replace(/-/g, '').slice(0, 12)}`, inviteType: 'LINK', maxUses: 0, invitedBy: commissioner.user.id, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  const joined = await getApp().inject({ method: 'POST', url: API_ROUTES.invitations.accept, headers: member.headers, payload: { inviteCode: link.inviteCode } });
  expect(joined.statusCode).toBe(201);
  const { squadId } = await getPrisma().squadMembership.findFirstOrThrow({ where: { leagueId, userId: member.user.id } });
  // The join's at-once email is a job (#3446) whose outbox row takes a key-share lock on the
  // league: run it now, so none is still waiting behind a test's held league row.
  await drainBackgroundJobs();
  return { commissioner, member, leagueId, squadId };
}

const membershipOf = async (leagueId: string, userId: string) =>
  getPrisma().leagueMembership.findUniqueOrThrow({ where: { leagueId_userId: { leagueId, userId } }, select: { status: true, role: true } });

const membershipStatusOf = async (leagueId: string, userId: string) =>
  (await getPrisma().leagueMembership.findUniqueOrThrow({ where: { leagueId_userId: { leagueId, userId } }, select: { status: true } })).status;

describe('a league membership never ends while a seat is taken for that member', () => {
  it('refuses with 400 LEAGUE_MEMBERSHIP_REQUIRED to seat a member who left on another task, though this task still remembers them as a member', async () => {
    const { commissioner, member, leagueId, squadId } = await leagueWithMember('Stale Member Add');
    // This task: its own membership cache, as each API task keeps one (#1438).
    const cache = new LeagueMembershipCache(30_000, () => new Date());
    const prisma = getAppPrisma();
    const squads = new SquadService({
      now: () => new Date(),
      squads: new PrismaSquadRepository(prisma, rowLocksOver(prisma)),
      squadMemberships: new PrismaSquadMembershipRepository(prisma, rowLocksOver(prisma)),
      leagueMemberships: new PrismaLeagueMembershipRepository(prisma, cache, rowLocksOver(prisma)),
      users: new PrismaUserRepository(prisma, rowLocksOver(prisma)),
      standings: integrationAdapters(prisma).contestEntryStandings,
      membershipTransaction: new PrismaMembershipTransaction(prisma, cache, rowLocksOver(prisma)),
    });
    // A request on this task reads the member's membership: kept, ACTIVE.
    await runWithReadMemo(() => new PrismaLeagueMembershipRepository(prisma, cache, rowLocksOver(prisma)).findByLeagueAndUser(leagueId, member.user.id));

    // The member leaves on another task; this task's cache is not told.
    expect((await leave(member, leagueId)).statusCode).toBe(200);
    const added = runWithReadMemo(() => asWriteRoute(() => squads.addOwner(leagueId, squadId, commissionerActor(commissioner.user.id), member.user.id)));

    await expect(added).rejects.toMatchObject({ code: 'LEAGUE_MEMBERSHIP_REQUIRED' });
    await expect(membershipStatusOf(leagueId, member.user.id)).resolves.toBe('INACTIVE');
    await expect(findInvariantViolations(leagueId)).resolves.toEqual([]);
  });

  /**
   * A member leaving and the commissioner adding them as an owner of their own team, both
   * waiting on the league's row; `first` waits first, so it takes the row first.
   */
  async function leaveAndAdd(name: string, first: 'LEAVE' | 'ADD') {
    const { commissioner, member, leagueId, squadId } = await leagueWithMember(name);
    // Each takes the league's membership lock; holding the row lets each make its reads before it.
    const holder = holdTransaction(getPrisma(), (tx) => tx.$queryRaw`SELECT id FROM "leagues" WHERE id = ${leagueId}::uuid FOR UPDATE`);
    const pid = await holder.ready;
    const sendLeave = () => leave(member, leagueId);
    const sendAdd = () => addOwner(commissioner, leagueId, squadId, member.user.id);

    const firstAnswer = first === 'LEAVE' ? sendLeave() : sendAdd();
    // Fails unless the first request waits on the held row.
    await waitUntilBlockedBy(getPrisma(), pid);
    const secondAnswer = first === 'LEAVE' ? sendAdd() : sendLeave();
    await waitUntilBlockedThrough(getPrisma(), pid, 2);
    await holder.release();
    const [one, two] = await Promise.all([firstAnswer, secondAnswer]);
    return { leagueId, member, left: first === 'LEAVE' ? one : two, added: first === 'LEAVE' ? two : one };
  }

  it('refuses with 400 LEAGUE_MEMBERSHIP_REQUIRED to add as an owner a member whose leave took the league first, seating nobody', async () => {
    const { leagueId, member, left, added } = await leaveAndAdd('Leave Then Add', 'LEAVE');

    expect(left.statusCode).toBe(200);
    expect(statusAndCode(added)).toBe('400 LEAGUE_MEMBERSHIP_REQUIRED');
    await expect(membershipStatusOf(leagueId, member.user.id)).resolves.toBe('INACTIVE');
    await expect(findInvariantViolations(leagueId)).resolves.toEqual([]);
  });

  it('ends the seat of a member added as an owner just before their leave took the league', async () => {
    const { leagueId, member, left, added } = await leaveAndAdd('Add Then Leave', 'ADD');

    expect(statusAndCode(added)).toBe('201');
    expect(left.statusCode).toBe(200);
    await expect(membershipStatusOf(leagueId, member.user.id)).resolves.toBe('INACTIVE');
    await expect(getPrisma().squadMembership.count({ where: { leagueId, userId: member.user.id, status: 'ACTIVE' } })).resolves.toBe(0);
    await expect(findInvariantViolations(leagueId)).resolves.toEqual([]);
  });
  /** A member leaving and the commissioner promoting them, both waiting on the league's row; `first` takes it first. */
  async function leaveAndPromote(name: string, first: 'LEAVE' | 'PROMOTE') {
    const { commissioner, member, leagueId } = await leagueWithMember(name);
    const holder = holdTransaction(getPrisma(), (tx) => tx.$queryRaw`SELECT id FROM "leagues" WHERE id = ${leagueId}::uuid FOR UPDATE`);
    const pid = await holder.ready;
    const sendLeave = () => leave(member, leagueId);
    const sendPromote = () => promote(commissioner, leagueId, member.user.id);

    const firstAnswer = first === 'LEAVE' ? sendLeave() : sendPromote();
    // Fails unless the first request waits on the held row.
    await waitUntilBlockedBy(getPrisma(), pid);
    const secondAnswer = first === 'LEAVE' ? sendPromote() : sendLeave();
    await waitUntilBlockedThrough(getPrisma(), pid, 2);
    await holder.release();
    const [one, two] = await Promise.all([firstAnswer, secondAnswer]);
    return { leagueId, member, left: first === 'LEAVE' ? one : two, promoted: first === 'LEAVE' ? two : one };
  }

  it('refuses with 400 LEAGUE_MEMBER_INACTIVE to promote a member whose leave took the league first, leaving their ended membership a plain member', async () => {
    const { leagueId, member, left, promoted } = await leaveAndPromote('Leave Then Promote', 'LEAVE');

    expect(left.statusCode).toBe(200);
    expect(statusAndCode(promoted)).toBe('400 LEAGUE_MEMBER_INACTIVE');
    await expect(membershipOf(leagueId, member.user.id)).resolves.toEqual({ status: 'INACTIVE', role: 'MEMBER' });
    await expect(findInvariantViolations(leagueId)).resolves.toEqual([]);
  });

  it('lets a member promoted just before their leave took the league leave as a commissioner, another commissioner staying', async () => {
    const { leagueId, member, left, promoted } = await leaveAndPromote('Promote Then Leave', 'PROMOTE');

    expect(promoted.statusCode).toBe(200);
    expect(left.statusCode).toBe(200);
    await expect(membershipOf(leagueId, member.user.id)).resolves.toEqual({ status: 'INACTIVE', role: 'COMMISSIONER' });
    await expect(findInvariantViolations(leagueId)).resolves.toEqual([]);
  });
});

