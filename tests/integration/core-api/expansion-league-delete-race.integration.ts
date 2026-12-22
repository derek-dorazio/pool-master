/**
 * A contest's expansion and the permanent delete of its league, at the same moment (#3571). The
 * expansion's payment line names the league, so its insert takes a key share on the league's row;
 * the league's delete holds that row `FOR UPDATE`, then its teams, then its contests
 * (`architecture-rules.md` §5: league, team, contest). The expansion takes the league's row before
 * the contest's, so the two take turns. Before, it took the contest first and met the league only
 * at the insert, the opposite order to the delete's, and the two could deadlock. A holder on its
 * own connection fixes which of them waits first. The league's row is taken `FOR UPDATE`, so a status
 * move waits for the expansion or the expansion for it, and the status read under it is the one the
 * expansion is written under: a commissioner's expansion is refused once an inactivation commits.
 */
import { randomUUID } from 'node:crypto';
import { LeaguePaymentKind, LeagueStatus } from '@poolmaster/shared/domain';
import type { ContestExpansionWrite } from '@poolmaster/shared/db';
import { PrismaContestExpansionRepository } from '../../../packages/core-api/src/adapters';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { holdContestLocks, holdTransaction, waitUntilBlockedThrough } from '../contest-lock';
import { anySeason } from '../../support/contest-rows';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const expansions = () => new PrismaContestExpansionRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
/** A root admin's grant, written in a league of any status. */
const expansionOf = (leagueId: string, contestId: string, payerId: string): ContestExpansionWrite => ({
  contestId,
  leagueId,
  entriesPerContest: 200,
  payerId,
  kind: LeaguePaymentKind.CONTEST_EXPANSION_GRANT,
  amountCents: 0,
  describe: (expandedTo) => `${String(expandedTo ?? 'none')} to 200`,
  grantReason: 'Charity',
  whileLeagueStatusIn: Object.values(LeagueStatus),
});
/** The commissioner's permanent delete of the league, through the real route. */
const deleteLeague = (leagueId: string, leagueCode: string, headers: Record<string, string>) =>
  getApp().inject({ method: 'DELETE', url: `/api/v1/leagues/${leagueId}`, headers, payload: { leagueCode } });

/** An inactive league with a team and a contest; its commissioner deletes it, and a root admin expands the contest. */
async function contestInInactiveLeague() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const owner = await createTestUser({ displayName: `Expansion Delete ${suffix}` });
  const payer = await createTestUser({ isRootAdmin: true });
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `XDR${suffix.toUpperCase()}`, name: `Expansion Delete ${suffix}`, status: 'INACTIVE' } });
  await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: owner.user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() } });
  const team = await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `Expansion Team ${suffix}` } });
  const contest = await prisma.contest.create({ data: { leagueId: league.id, ...(await anySeason(prisma, 2026)), name: `Expansion Contest ${suffix}`, contestType: 'TIERED' } });
  return { league, team, contest, owner, payer: payer.user };
}

describe('A contest\'s expansion and the delete of its league, at the same moment (#3571)', () => {
  it('expands the contest and then deletes the league with it, never a deadlock, when the expansion starts first and waits before its payment line', async () => {
    const { league, team, contest, owner, payer } = await contestInInactiveLeague();
    // Another session holds the expansions table, so the expansion stops at its read of the contest's
    // highest band, holding every lock it takes before that read and none it takes after.
    const holder = holdTransaction(getPrisma(), async (tx) => {
      await tx.$executeRaw`LOCK TABLE "contest_expansions" IN ACCESS EXCLUSIVE MODE`;
    });
    const holderPid = await holder.ready;

    const expanded = expansions().expand(expansionOf(league.id, contest.id, payer.id));
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);
    const deletion = deleteLeague(league.id, league.leagueCode, owner.headers);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 2);
    await holder.release();
    const [expandOutcome, deleteOutcome] = await Promise.allSettled([expanded, deletion]);

    expect(expandOutcome).toMatchObject({ status: 'fulfilled', value: { status: 'expanded', expandedTo: 200 } });
    expect(deleteOutcome).toMatchObject({ status: 'fulfilled', value: { statusCode: 200 } });
    await expect(getPrisma().league.findUnique({ where: { id: league.id }, select: { id: true } })).resolves.toBeNull();
    await expect(getPrisma().squad.findUnique({ where: { id: team.id }, select: { id: true } })).resolves.toBeNull();
    await expect(getPrisma().contest.findUnique({ where: { id: contest.id }, select: { id: true } })).resolves.toBeNull();
  });

  it('answers that the league is gone, writing nothing, when the delete waits for the contest first and the expansion behind it', async () => {
    const { league, contest, owner, payer } = await contestInInactiveLeague();
    const holder = holdContestLocks(getPrisma(), [contest.id]);
    const holderPid = await holder.ready;

    const deletion = deleteLeague(league.id, league.leagueCode, owner.headers);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);
    const expanded = expansions().expand(expansionOf(league.id, contest.id, payer.id));
    await waitUntilBlockedThrough(getPrisma(), holderPid, 2);
    await holder.release();
    const [deleteOutcome, expandOutcome] = await Promise.allSettled([deletion, expanded]);

    expect(deleteOutcome).toMatchObject({ status: 'fulfilled', value: { statusCode: 200 } });
    expect(expandOutcome).toEqual({ status: 'fulfilled', value: { status: 'leagueGone' } });
    await expect(getPrisma().leaguePayment.count({ where: { leagueId: league.id } })).resolves.toBe(0);
  });

  it('refuses a commissioner\'s expansion, writing nothing, when an inactivation of its league commits while the expansion waits for the league', async () => {
    const { league, contest, payer } = await contestInInactiveLeague();
    await getPrisma().league.update({ where: { id: league.id }, data: { status: LeagueStatus.ACTIVE } });
    // The league's inactivation, its status moved and not yet committed.
    const inactivation = holdTransaction(getPrisma(), async (tx) => {
      await tx.$executeRaw`UPDATE "leagues" SET status = 'INACTIVE' WHERE id = ${league.id}::uuid`;
    });
    const pid = await inactivation.ready;

    const expanded = expansions().expand({ ...expansionOf(league.id, contest.id, payer.id), kind: LeaguePaymentKind.CONTEST_EXPANSION_PAYMENTS_OFF, grantReason: null, whileLeagueStatusIn: [LeagueStatus.ACTIVE] });
    await waitUntilBlockedThrough(getPrisma(), pid, 1);
    await inactivation.release();

    await expect(expanded).resolves.toEqual({ status: 'leagueNotIn', leagueStatus: LeagueStatus.INACTIVE });
    await expect(getPrisma().leaguePayment.count({ where: { leagueId: league.id } })).resolves.toBe(0);
  });
});
