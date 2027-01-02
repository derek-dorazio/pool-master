/**
 * The year end against a change of the year's results, at the same moment (#4017). A league's close
 * copies its contests' finishes into the closed year's own rows, and a Re-settle rewrites those
 * finishes: the close takes the league's row `FOR UPDATE` before its first read and a Re-settle
 * takes it by key share before it reads whether the year is open, so whichever comes first ends
 * first and the closed rows always say what the contest's finishes say. The hourly check's move to
 * CLOSING takes no lock a result write takes, and needs none: a score write that read the year OPEN
 * can commit after a league's close has read, and does no harm, because the close copies the
 * contests' finishes, only a Re-settle rewrites those, and that Re-settle is refused and reported.
 * A holder on its own connection fixes which comes first.
 */
import { ChampionshipYearStatus, matchPlaceOf } from '@poolmaster/shared/domain';
import { beginClosingYearOf } from '../../support/championship-years';
import { expectDefined } from '../../support/expect-defined';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { STANDARD_PROFILE, TOP_TEN_PROFILE } from '../../support/points-profiles';
import { championshipYearCloser } from '../closed-league-years';
import { holdTransaction, waitUntilBlockedThrough } from '../contest-lock';
import { cleanupTestData, createTestUser, drainBackgroundJobs, getApp, getPrisma, integrationAdapters, integrationSettlementWiring, setupIntegrationTests, teardownIntegrationTests, viaJobUnit, integrationOwners } from '../helpers';
import { createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import { testDomainEvents } from '../../support/domain-events';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { correctResult, seasonPlayed } from '../season-of-two-weeks';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** The CLOSE_LEAGUE_CHAMPIONSHIP_YEAR job's close, as the job runs it. */
const closer = () => championshipYearCloser(() => new Date());

/**
 * A settled contest of two teams, the first ahead by week 1's first game, which has since been
 * corrected so the second is ahead: a Re-settle swaps their finishes. Its automatic Re-settle is
 * set aside, so only the test's own settle of the contest runs.
 */
async function correctedContest() {
  const prisma = getPrisma();
  const season = await seasonPlayed(new Date(), { teams: 2 });
  await season.completeWeek(season.week1);
  await season.completeWeek(season.week2);
  const week1Slot = expectDefined(season.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === season.week1.input.contestSeasonSlotId));
  const correct = async (winnerSideNumber: number) => {
    const game = expectDefined((await integrationOwners().events.sportEventRoundMatches.findResultsBySportEvent(season.event.id)).find((match) => match.id === season.week1.games[0]?.id));
    await correctResult(season.event.id, matchPlaceOf(game), { winnerSideNumber, sides: [AWAY_SIDE, HOME_SIDE].map((sideNumber) => ({ sideNumber, score: sideNumber === winnerSideNumber ? 24 : 20 })) });
  };
  await correct(AWAY_SIDE);
  await drainBackgroundJobs();
  await prisma.backgroundJob.deleteMany({ where: { type: 'SETTLE_SLOT_CONTESTS', status: 'QUEUED' } });
  const { leagueId, championshipYear } = await prisma.contest.findUniqueOrThrow({ where: { id: season.contest.id }, select: { leagueId: true, championshipYear: true } });
  /** Each team's place in the contest, best first, as the contest's own finishes say it. */
  const finishes = () => prisma.contestSquadFinish.findMany({ where: { contestId: season.contest.id }, orderBy: { place: 'asc' }, select: { squadId: true, place: true } });
  /** The same, as the closed year says it. */
  const closed = () => prisma.leagueChampionshipYearContestFinish.findMany({ where: { yearContest: { contestId: season.contest.id } }, orderBy: { place: 'asc' }, select: { squadId: true, place: true } });
  // The correction raised week 1's results revision, so the contest is due on it: its settle is the Re-settle (#4553).
  const settlement = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
  const resettle = () => viaJobUnit(() => settlement.settleContest(season.contest.id, { settleAt: new Date() }));
  return { ...season, week1Slot, correct, key: { leagueId, championshipYear }, finishes, closed, resettle };
}

describe('A league\'s close of its championship year and a Re-settle of one of its contests, at the same moment (#4017)', () => {
  it('closes the year on the corrected finishes when the Re-settle came first: the close waits for it before it reads them', async () => {
    const contest = await correctedContest();
    const before = await contest.finishes();
    expect(before.map((finish) => finish.place)).toEqual([1, 2]);
    // The Re-settle found the year open and stops at its writes, holding the league.
    const holder = holdTransaction(getPrisma(), async (tx) => { await tx.$executeRaw`LOCK TABLE "contest_squad_finishes" IN EXCLUSIVE MODE`; });
    const holderPid = await holder.ready;
    const resettled = contest.resettle();
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);
    await beginClosingYearOf(getPrisma(), contest.event.id);

    const closed = closer().closeJobYear(contest.key);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 2);
    await holder.release();

    await expect(resettled).resolves.toMatchObject({ yearClosed: false, slotsSettled: 1 });
    await expect(closed).resolves.toEqual({ changedCount: 1 });
    const corrected = await contest.finishes();
    expect(corrected.map((finish) => finish.squadId)).toEqual(before.map((finish) => finish.squadId).reverse());
    expect(await contest.closed()).toEqual(corrected);
  });

  it('leaves the contest and the closed year as they were when the close came first: the Re-settle waits for it, then finds the year closing and changes nothing', async () => {
    const contest = await correctedContest();
    const before = await contest.finishes();
    await beginClosingYearOf(getPrisma(), contest.event.id);
    // The close has read the finishes and stops at its first write, holding the league.
    const holder = holdTransaction(getPrisma(), async (tx) => { await tx.$executeRaw`LOCK TABLE "league_championship_years" IN EXCLUSIVE MODE`; });
    const holderPid = await holder.ready;
    const closed = closer().closeJobYear(contest.key);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);

    const resettled = contest.resettle();
    await waitUntilBlockedThrough(getPrisma(), holderPid, 2);
    await holder.release();

    await expect(closed).resolves.toEqual({ changedCount: 1 });
    await expect(resettled).resolves.toMatchObject({ yearClosed: true, slotsSettled: 0, corrected: [] });
    expect(await contest.finishes()).toEqual(before);
    expect(await contest.closed()).toEqual(before);
  });
});

describe('A league\'s close of its championship year and a change of its scoring and championship name, at the same moment (#3998)', () => {
  it('closes the year on the profile and the name it read, the change waiting for the close and then standing for the league alone, so the frozen ids and the frozen points never disagree', async () => {
    const contest = await correctedContest();
    await beginClosingYearOf(getPrisma(), contest.event.id);
    const { cupName } = await getPrisma().league.findUniqueOrThrow({ where: { id: contest.key.leagueId }, select: { cupName: true } });
    // The close has scored the finishes and stops at its first write, holding the league.
    const holder = holdTransaction(getPrisma(), async (tx) => { await tx.$executeRaw`LOCK TABLE "league_championship_years" IN EXCLUSIVE MODE`; });
    const holderPid = await holder.ready;
    const closed = closer().closeJobYear(contest.key);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);

    const changed = getPrisma().league.update({ where: { id: contest.key.leagueId }, data: { cupName: 'Renamed Cup', platformPointsProfileId: TOP_TEN_PROFILE.id }, select: { cupName: true } }).then((league) => league.cupName);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 2);
    await holder.release();

    await expect(closed).resolves.toEqual({ changedCount: 1 });
    await expect(changed).resolves.toBe('Renamed Cup');
    await expect(getPrisma().leagueChampionshipYear.findUniqueOrThrow({ where: { leagueId_championshipYear: contest.key }, select: { cupName: true, platformPointsProfileId: true } }))
      .resolves.toEqual({ cupName, platformPointsProfileId: STANDARD_PROFILE.id });
  });
});

describe('The hourly check\'s move to CLOSING and a result write of the year, at the same moment (#4017)', () => {
  it('takes the result while the move is not committed and refuses the next with 409 CHAMPIONSHIP_YEAR_CLOSED after it, the closed rows saying what the contest says', async () => {
    const contest = await correctedContest();
    const admin = await createTestUser({ isRootAdmin: true });
    const gameId = (await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: contest.week1.games[0]?.id }, select: { id: true } })).id;
    const save = (score: number) => getApp().inject({
      method: 'PUT', url: `/api/v1/events/${contest.event.id}/games/${gameId}/sides/${String(AWAY_SIDE)}/line`, headers: admin.headers,
      payload: { final: { score, shootoutScore: null }, note: 'The league confirmed it.' },
    });
    const holder = holdTransaction(getPrisma(), async (tx) => {
      await tx.championshipYear.update({ where: { id: contest.key.championshipYear }, data: { status: ChampionshipYearStatus.CLOSING } });
    });
    const holderPid = await holder.ready;

    // The check's own move of the same year waits, and finds it already moved.
    const moved = viaJobUnit(() => integrationAdapters().championshipYears.startClosing(contest.key.championshipYear));
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);
    const during = await save(31);
    await holder.release();
    const after = await save(35);

    await expect(moved).resolves.toBe(false);
    expect(during.statusCode).toBe(200);
    expect([after.statusCode, after.json<{ error?: { code: string } }>().error?.code]).toEqual([409, 'CHAMPIONSHIP_YEAR_CLOSED']);
    await expect(getPrisma().sportEventRoundMatchGameSideResult.findFirstOrThrow({ where: { sportEventRoundMatchGameId: gameId, side: { sideNumber: AWAY_SIDE } }, select: { score: true } })).resolves.toEqual({ score: 31 });
    await expect(closer().closeJobYear(contest.key)).resolves.toEqual({ changedCount: 1 });
    expect(await contest.closed()).toEqual(await contest.finishes());
  });
});
