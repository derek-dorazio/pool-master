/**
 * A cup's crowning and the permanent delete of its league, at the same moment (#3572). The crowning
 * moves the cup's status and then inserts its standings, whose teams' foreign keys take key shares
 * on the teams; the league's delete holds the league's row, then its teams `FOR UPDATE`, then its
 * cups by cascade (`architecture-rules.md` §5: league, team, ...). The crowning takes its league's
 * row before it moves the cup, so the two take turns. Before, it held the cup and met the teams
 * only at the insert, the opposite order to the delete's, and the two could deadlock. A holder on
 * its own connection fixes which of them waits first.
 */
import { randomUUID } from 'node:crypto';
import { CupTrophy } from '@poolmaster/shared/domain';
import { PrismaCupRepository } from '../../../packages/core-api/src/adapters';
import {
  cleanupTestData,
  createTestUser,
  ensureSeasonCupDefinition,
  getApp,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { holdTransaction, waitUntilBlockedThrough } from '../contest-lock';
import { fixtureSeasonId, freshEventEdition } from '../../support/event-edition';
import { STANDARD_PROFILE } from '../../support/points-profiles';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const cups = () => new PrismaCupRepository(getAppPrisma());
/** The commissioner's permanent delete of the league, through the real route. */
const deleteLeague = (leagueId: string, leagueCode: string, headers: Record<string, string>) =>
  getApp().inject({ method: 'DELETE', url: `/api/v1/leagues/${leagueId}`, headers, payload: { leagueCode } });

/** An inactive league with two teams and an open cup to crown; its commissioner deletes the league. */
async function openCupInInactiveLeague() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const owner = await createTestUser({ displayName: `Crown Delete ${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `CDR${suffix.toUpperCase()}`, name: `Crown Delete ${suffix}`, status: 'INACTIVE' } });
  await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: owner.user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() } });
  const teams = [
    await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `Eagles ${suffix}` } }),
    await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `Birdies ${suffix}` } }),
  ];
  const { sportLeagueId } = await freshEventEdition(prisma, { championshipYear: 2026 });
  await fixtureSeasonId(prisma, sportLeagueId, 2026);
  const cup = await cups().ensure({ leagueId: league.id, championshipYear: 2026, sportLeagueId, cupDefinitionId: await ensureSeasonCupDefinition(sportLeagueId, prisma) });
  const crowning = {
    crownedAt: new Date('2026-09-30T12:00:00.000Z'),
    pointsProfileId: STANDARD_PROFILE.id,
    standings: teams.map((team, index) => ({
      cupId: cup.id, squadId: team.id, position: index + 1, displayPosition: String(index + 1), points: 1000 - index * 200, wins: index === 0 ? 1 : 0, podiums: 1, contestsCounted: 1,
      trophy: index === 0 ? CupTrophy.CHAMPION : CupTrophy.RUNNER_UP,
    })),
  };
  return { league, teams, cup, crowning, owner };
}

describe('A cup\'s crowning and the delete of its league, at the same moment (#3572)', () => {
  it('crowns the cup and then deletes the league with it, never a deadlock, when the crowning starts first and waits before its standings', async () => {
    const { league, teams, cup, crowning, owner } = await openCupInInactiveLeague();
    // Another session holds the standings table, so the crowning stops at its insert, holding the
    // cup it moved and none of the teams the insert names.
    const holder = holdTransaction(getPrisma(), async (tx) => {
      await tx.$executeRaw`LOCK TABLE "cup_standings" IN ACCESS EXCLUSIVE MODE`;
    });
    const holderPid = await holder.ready;

    const crowned = cups().crown(cup.id, crowning);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);
    const deletion = deleteLeague(league.id, league.leagueCode, owner.headers);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 2);
    await holder.release();
    const [crownOutcome, deleteOutcome] = await Promise.allSettled([crowned, deletion]);

    expect(crownOutcome.status === 'rejected' ? String(crownOutcome.reason) : crownOutcome.value?.id).toBe(cup.id);
    expect(deleteOutcome).toMatchObject({ status: 'fulfilled', value: { statusCode: 200 } });
    await expect(getPrisma().league.findUnique({ where: { id: league.id }, select: { id: true } })).resolves.toBeNull();
    await expect(getPrisma().squad.count({ where: { id: { in: teams.map((team) => team.id) } } })).resolves.toBe(0);
    await expect(getPrisma().cup.findUnique({ where: { id: cup.id }, select: { id: true } })).resolves.toBeNull();
  });
});
