/**
 * 18.A — a contest settles when a covered slot finishes, not when its event does, against Postgres
 * through the app's own route and job runner. In a season played as one event over two weeks, a
 * root admin completing week 1's slot leaves the event in progress, and week 1 settles on its own.
 */
import { expect } from '@jest/globals';
import { ContestStatus, SeasonSlotStatus, SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaSportEventRoundMatchRepository } from '../../../packages/core-api/src/adapters';
import { expectDefined } from '../../support/expect-defined';
import { HOME_SIDE } from '../../support/match-sides';
import { singleGameResult } from '../../support/match-rows';
import { cleanupTestData, createTestUser, drainBackgroundJobs, getApp, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { GAMES_PER_WEEK, homePicks, predictionService, seedSeasonOfTwoWeeks } from '../season-of-two-weeks';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** Every game of `gameIds` played, the home team winning 20-17. */
async function playGames(sportEventId: string, gameIds: readonly string[]) {
  const matches = new PrismaSportEventRoundMatchRepository(getAppPrisma());
  const games = (await matches.findBySportEvent(sportEventId)).filter((game) => gameIds.includes(game.id));
  for (const game of games) {
    // poolmaster-allow-query-in-loop: a test week's two games
    await matches.applyResult({ result: singleGameResult(game, { winnerSideNumber: HOME_SIDE, scores: [17, 20] }), sideFill: null, standings: [] });
  }
}

/** The season with the entry's home picks submitted for both weeks and every game played, home winning each. */
async function seasonPlayed() {
  const season = await seedSeasonOfTwoWeeks();
  const service = predictionService();
  for (const week of [season.week1, season.week2]) {
    // poolmaster-allow-query-in-loop: two weeks
    await service.saveGamePicks({ ...week.input, picks: homePicks(week.games), tiebreakerValue: 37 });
    // poolmaster-allow-query-in-loop: two weeks
    await service.submitGamePicks(week.input);
  }
  await playGames(season.event.id, [...season.week1.games, ...season.week2.games].map((game) => game.id));
  const admin = await createTestUser({ displayName: 'Settle By Slot Admin', isRootAdmin: true });
  /** A root admin completes one week's Season slot, and its follow-up jobs run. */
  const completeWeek = async (week: typeof season.week1) => {
    const covered = expectDefined(season.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === week.input.contestSeasonSlotId));
    const res = await getApp().inject({
      method: 'POST',
      url: `/api/v1/events/${season.event.id}/slots/${covered.seasonSlotId}/status`,
      headers: admin.headers,
      payload: { toStatus: SeasonSlotStatus.COMPLETED },
    });
    expect(res.statusCode).toBe(200);
    await drainBackgroundJobs();
  };
  const settled = async () => {
    const prisma = getPrisma();
    const [slotStandings, totals, contest, event] = await Promise.all([
      prisma.contestEntrySlotStanding.findMany({ where: { contestId: season.contest.id }, select: { contestSeasonSlotId: true, totalScore: true, position: true } }),
      prisma.contestEntryStanding.findMany({ where: { contestId: season.contest.id }, select: { totalScore: true, position: true } }),
      prisma.contest.findUniqueOrThrow({ where: { id: season.contest.id }, select: { status: true } }),
      prisma.sportEvent.findUniqueOrThrow({ where: { id: season.event.id }, select: { status: true } }),
    ]);
    return { slotStandings, totals, contestStatus: contest.status, eventStatus: event.status };
  };
  return { ...season, completeWeek, settled };
}

describe('a contest settles when a covered slot finishes, not when its event does (18.A)', () => {
  it('settles pick\'em week 1 when its slot completes while the season event is still in progress, and the totals only after week 2', async () => {
    const { week1, week2, completeWeek, settled } = await seasonPlayed();

    await completeWeek(week1);

    const afterWeek1 = await settled();
    expect(afterWeek1.eventStatus).toBe(SportEventStatus.IN_PROGRESS);
    expect(afterWeek1.slotStandings).toEqual([{ contestSeasonSlotId: week1.input.contestSeasonSlotId, totalScore: GAMES_PER_WEEK, position: 1 }]);
    expect(afterWeek1.totals).toEqual([]);
    expect(afterWeek1.contestStatus).not.toBe(ContestStatus.COMPLETED);

    await completeWeek(week2);

    const afterWeek2 = await settled();
    expect(afterWeek2.eventStatus).toBe(SportEventStatus.COMPLETED);
    expect(afterWeek2.slotStandings).toEqual(expect.arrayContaining([
      { contestSeasonSlotId: week1.input.contestSeasonSlotId, totalScore: GAMES_PER_WEEK, position: 1 },
      { contestSeasonSlotId: week2.input.contestSeasonSlotId, totalScore: GAMES_PER_WEEK, position: 1 },
    ]));
    expect(afterWeek2.totals).toEqual([{ totalScore: 2 * GAMES_PER_WEEK, position: 1 }]);
    expect(afterWeek2.contestStatus).toBe(ContestStatus.COMPLETED);
  });
});
