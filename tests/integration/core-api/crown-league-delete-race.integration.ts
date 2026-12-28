/**
 * A cup's crowning and the permanent delete of its league, at the same moment (#3572). The crowning
 * moves the cup's status and then inserts its standings, whose teams' foreign keys take key shares
 * on the teams; the league's delete holds the league's row, then its teams `FOR UPDATE`, then its
 * cups by cascade (`architecture-rules.md` §5: league, team, ...). The crowning takes its league's
 * row and its standings' teams' rows, by key share, before it moves the cup, so the two take turns. Before, it held the cup and met the teams
 * only at the insert, the opposite order to the delete's, and the two could deadlock. A holder on
 * its own connection fixes which of them waits first.
 */
import { randomUUID } from 'node:crypto';
import { CupTrophy } from '@poolmaster/shared/domain';
import { PrismaCupRepository } from '../../../packages/core-api/src/adapters';
import { asWriteRoute,
  cleanupTestData,
  createTestUser,
  ensureSeasonCupDefinition,
  getApp,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
} from '../helpers';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { holdTransaction, waitUntilBlockedThrough } from '../contest-lock';
import { fixtureSeasonId, freshEventEdition } from '../../support/event-edition';
import { STANDARD_PROFILE } from '../../support/points-profiles';
import { expectDefined } from '../../support/expect-defined';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const cups = () => new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
/** The commissioner's permanent delete of the league, through the real route. */
const deleteLeague = (leagueId: string, leagueCode: string, headers: Record<string, string>) =>
  getApp().inject({ method: 'DELETE', url: `/api/v1/leagues/${leagueId}`, headers, payload: { leagueCode } });
/** A root admin's delete of an inactive team, through the real route. */
const deleteTeam = (leagueId: string, squadId: string, headers: Record<string, string>) =>
  getApp().inject({ method: 'DELETE', url: API_ROUTES.squads.detail(leagueId, squadId), headers: withoutJsonBodyHeaders(headers) });

/** An inactive league with two teams and an open cup to crown; its commissioner deletes the league. */
async function openCupInInactiveLeague() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const owner = await createTestUser({ displayName: `Crown Delete ${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `CDR${suffix.toUpperCase()}`, name: `Crown Delete ${suffix}`, status: 'INACTIVE' } });
  await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: owner.user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() } });
  const teams = [
    await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `Eagles ${suffix}` } }),
    // An inactive team, which a root admin may delete.
    await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `Birdies ${suffix}`, status: 'INACTIVE' } }),
  ];
  const { sportLeagueId } = await freshEventEdition(prisma, { championshipYear: 2026 });
  await fixtureSeasonId(prisma, sportLeagueId, 2026);
  const cup = await asWriteRoute(async () => cups().ensure({ leagueId: league.id, championshipYear: 2026, sportLeagueId, cupDefinitionId: await ensureSeasonCupDefinition(sportLeagueId, prisma) }));
  const crowning = {
    crownedAt: new Date('2026-09-30T12:00:00.000Z'),
    pointsProfileId: STANDARD_PROFILE.id,
    contests: [],
    standings: teams.map((team, index) => ({
      cupId: cup.id, squadId: team.id, position: index + 1, displayPosition: String(index + 1), points: 1000 - index * 200, wins: index === 0 ? 1 : 0, podiums: 1, contestsCounted: 1,
      trophy: index === 0 ? CupTrophy.CHAMPION : CupTrophy.RUNNER_UP,
    })),
  };
  const rootAdmin = await createTestUser({ isRootAdmin: true });
  return { league, teams, cup, crowning, owner, rootAdmin };
}

describe('A cup\'s crowning and the delete of its league, at the same moment (#3572)', () => {
  it('crowns the cup and then deletes the league with it, never a deadlock, when the crowning starts first and waits before its standings', async () => {
    const { league, teams, cup, crowning, owner } = await openCupInInactiveLeague();
    // Another session holds the standings table, so the crowning stops at its insert holding the
    // cup it moved (and, with the fix, the league and teams it took first; on main, none of them).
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

    expect(crownOutcome.status === 'rejected' ? String(crownOutcome.reason) : (crownOutcome.value.status === 'crowned' ? crownOutcome.value.cup.id : crownOutcome.value.status)).toBe(cup.id);
    expect(deleteOutcome).toMatchObject({ status: 'fulfilled', value: { statusCode: 200 } });
    await expect(getPrisma().league.findUnique({ where: { id: league.id }, select: { id: true } })).resolves.toBeNull();
    await expect(getPrisma().squad.count({ where: { id: { in: teams.map((team) => team.id) } } })).resolves.toBe(0);
    await expect(getPrisma().cup.findUnique({ where: { id: cup.id }, select: { id: true } })).resolves.toBeNull();
  });

  it('crowns the cup and then deletes the league with it, never a deadlock, when the crowning waits for the cup first and the delete behind it', async () => {
    const { league, cup, crowning, owner } = await openCupInInactiveLeague();
    // Another writer holds the cup, so the crowning waits for it with whatever it took before it.
    const holder = holdTransaction(getPrisma(), async (tx) => {
      await tx.$queryRaw`SELECT id FROM "cups" WHERE id = ${cup.id}::uuid FOR UPDATE`;
    });
    const holderPid = await holder.ready;

    const crowned = cups().crown(cup.id, crowning);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);
    const deletion = deleteLeague(league.id, league.leagueCode, owner.headers);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 2);
    await holder.release();
    const [crownOutcome, deleteOutcome] = await Promise.allSettled([crowned, deletion]);

    expect(crownOutcome.status === 'rejected' ? String(crownOutcome.reason) : (crownOutcome.value.status === 'crowned' ? crownOutcome.value.cup.id : crownOutcome.value.status)).toBe(cup.id);
    expect(deleteOutcome).toMatchObject({ status: 'fulfilled', value: { statusCode: 200 } });
    await expect(getPrisma().cup.findUnique({ where: { id: cup.id }, select: { id: true } })).resolves.toBeNull();
  });

  it('deletes the league and crowns nothing, never a deadlock, when the delete takes the league first and the crowning waits behind it', async () => {
    const { league, cup, crowning, owner } = await openCupInInactiveLeague();
    // Another writer holds the cup, so the delete stops at its cups holding the league and the teams.
    const holder = holdTransaction(getPrisma(), async (tx) => {
      await tx.$queryRaw`SELECT id FROM "cups" WHERE id = ${cup.id}::uuid FOR UPDATE`;
    });
    const holderPid = await holder.ready;

    const deletion = deleteLeague(league.id, league.leagueCode, owner.headers);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);
    const crowned = cups().crown(cup.id, crowning);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 2);
    await holder.release();
    const [deleteOutcome, crownOutcome] = await Promise.allSettled([deletion, crowned]);

    expect(deleteOutcome).toMatchObject({ status: 'fulfilled', value: { statusCode: 200 } });
    expect(crownOutcome.status === 'rejected' ? String(crownOutcome.reason) : crownOutcome.value).toEqual({ status: 'notCrowned' });
    await expect(getPrisma().cup.findUnique({ where: { id: cup.id }, select: { id: true } })).resolves.toBeNull();
  });

  it('crowns the cup without waiting while a join holds its league and a settlement or a seat write holds its teams, taking them only by key share', async () => {
    const { league, teams, cup, crowning } = await openCupInInactiveLeague();
    // A join holds the league FOR NO KEY UPDATE; a settlement holds the league and teams by key share; a seat write holds a team FOR NO KEY UPDATE.
    const holder = holdTransaction(getPrisma(), async (tx) => {
      await tx.$queryRaw`SELECT id FROM "leagues" WHERE id = ${league.id}::uuid FOR NO KEY UPDATE`;
      const [first, second] = [...teams].sort((left, right) => left.id.localeCompare(right.id));
      await tx.$queryRaw`SELECT id FROM "squads" WHERE id = ${first.id}::uuid FOR NO KEY UPDATE`;
      await tx.$queryRaw`SELECT id FROM "squads" WHERE id = ${second.id}::uuid FOR KEY SHARE`;
    });
    await holder.ready;

    try {
      await expect(cups().crown(cup.id, crowning)).resolves.toMatchObject({ status: 'crowned', cup: { id: cup.id } });
    } finally {
      await holder.release();
    }
  });

  it('crowns the cup and then refuses the delete of a team standing in it with SQUAD_DELETE_HAS_RESULTS, keeping it, never a deadlock, when the crowning starts first and waits before its standings', async () => {
    const { league, teams, cup, crowning, rootAdmin } = await openCupInInactiveLeague();
    const gone = expectDefined(teams[1], 'the inactive team');
    const holder = holdTransaction(getPrisma(), async (tx) => {
      await tx.$executeRaw`LOCK TABLE "cup_standings" IN ACCESS EXCLUSIVE MODE`;
    });
    const holderPid = await holder.ready;

    const crowned = cups().crown(cup.id, crowning);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);
    const deletion = deleteTeam(league.id, gone.id, rootAdmin.headers);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 2);
    await holder.release();
    const [crownOutcome, deleteOutcome] = await Promise.allSettled([crowned, deletion]);

    expect(crownOutcome.status === 'rejected' ? String(crownOutcome.reason) : (crownOutcome.value.status === 'crowned' ? crownOutcome.value.cup.id : crownOutcome.value.status)).toBe(cup.id);
    const refused = deleteOutcome.status === 'rejected' ? String(deleteOutcome.reason) : [deleteOutcome.value.statusCode, deleteOutcome.value.json<{ error: { code: string } }>().error.code];
    expect(refused).toEqual([400, 'SQUAD_DELETE_HAS_RESULTS']);
    await expect(getPrisma().cupStanding.count({ where: { cupId: cup.id, squadId: gone.id } })).resolves.toBe(1);
  });

  it('answers the standings out of date and writes nothing, never a failed insert, when a team\'s delete takes the team first and the crowning naming it waits behind it (#3592)', async () => {
    const { league, teams, cup, crowning, rootAdmin } = await openCupInInactiveLeague();
    const gone = expectDefined(teams[1], 'the inactive team');
    // Another session holds the team seats table, so the delete stops there holding the team.
    const holder = holdTransaction(getPrisma(), async (tx) => {
      await tx.$executeRaw`LOCK TABLE "squad_memberships" IN ACCESS EXCLUSIVE MODE`;
    });
    const holderPid = await holder.ready;

    const deletion = deleteTeam(league.id, gone.id, rootAdmin.headers);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);
    const crowned = cups().crown(cup.id, crowning);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 2);
    await holder.release();
    const [deleteOutcome, crownOutcome] = await Promise.allSettled([deletion, crowned]);

    expect(deleteOutcome).toMatchObject({ status: 'fulfilled', value: { statusCode: 200 } });
    expect(crownOutcome).toMatchObject({ status: 'fulfilled', value: { status: 'standingsOutOfDate' } });
    await expect(getPrisma().cup.findUnique({ where: { id: cup.id }, select: { status: true } })).resolves.toEqual({ status: 'OPEN' });
    await expect(getPrisma().cupStanding.count({ where: { cupId: cup.id } })).resolves.toBe(0);
  });
});
