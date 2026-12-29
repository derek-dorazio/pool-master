/**
 * 18.A — a contest settles when a covered slot finishes, not when its event does, against Postgres
 * through the app's own route and job runner. In a season played as one event over two weeks, a
 * root admin completing week 1's slot leaves the event in progress, and week 1 settles on its own.
 */
import { recordFinal } from '../../support/match-rows';
import { expect } from '@jest/globals';
import { ContestStatus, MatchStatus, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, SportEventStatus, gameNumbered, gameScoreOf, matchPlaceOf } from '@poolmaster/shared/domain';
import { PrismaSportEventRoundMatchRepository } from '../../../packages/core-api/src/adapters';
import { expectDefined } from '../../support/expect-defined';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { cleanupTestData, drainBackgroundJobs, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { GAMES_PER_WEEK, matchResults, seasonPlayed } from '../season-of-two-weeks';
import { FED_FACTS } from '../../support/fed-facts';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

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

describe('a result corrected after its slot completed (18.B)', () => {
  it('stores a score corrected on a final Match in a COMPLETED slot, leaves the settled standings as they were, and raises RESULT_CHANGED_AFTER_SETTLEMENT for that slot', async () => {
    const { event, contest, week1, completeWeek, settled } = await seasonPlayed();
    await completeWeek(week1);
    const before = await settled();
    const week1Slot = expectDefined(contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === week1.input.contestSeasonSlotId));
    const game = expectDefined((await new PrismaSportEventRoundMatchRepository(getAppPrisma()).findResultsBySportEvent(event.id)).find((match) => match.id === week1.games[0]?.id));

    // 20-17 becomes 21-17: the same winner, a different total.
    await recordFinal(matchResults(), event.id, matchPlaceOf(game), { winnerSideNumber: HOME_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 17 }, { sideNumber: HOME_SIDE, score: 21 }] }, FED_FACTS);

    const stored = expectDefined((await new PrismaSportEventRoundMatchRepository(getAppPrisma()).findResultsBySportEvent(event.id)).find((match) => match.id === game.id));
    expect(stored.status).toBe(MatchStatus.COMPLETED);
    expect(gameScoreOf(expectDefined(gameNumbered(stored, 1) ?? undefined), HOME_SIDE)).toBe(21);
    await drainBackgroundJobs();
    expect((await settled()).slotStandings).toEqual(before.slotStandings);
    await expect(getPrisma().providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, sportEventId: event.id },
      select: { status: true, severity: true, seasonSlotId: true },
    })).resolves.toEqual([{ status: ProviderSyncFindingStatus.OPEN, severity: ProviderSyncFindingSeverity.WARNING, seasonSlotId: week1Slot.seasonSlotId }]);
  });

  it('raises nothing when the sync repeats a completed Match\'s result, or corrects one in a slot still being played', async () => {
    const { event, week1, week2, completeWeek } = await seasonPlayed();
    await completeWeek(week1);
    const games = await new PrismaSportEventRoundMatchRepository(getAppPrisma()).findResultsBySportEvent(event.id);
    const week1Game = expectDefined(games.find((match) => match.id === week1.games[0]?.id));
    const week2Game = expectDefined(games.find((match) => match.id === week2.games[0]?.id));

    await recordFinal(matchResults(), event.id, matchPlaceOf(week1Game), { winnerSideNumber: HOME_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 17 }, { sideNumber: HOME_SIDE, score: 20 }] }, FED_FACTS);
    // Week 2's slot is not COMPLETED, so its correction is no finding either.
    await recordFinal(matchResults(), event.id, matchPlaceOf(week2Game), { winnerSideNumber: HOME_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 17 }, { sideNumber: HOME_SIDE, score: 24 }] }, FED_FACTS);

    await expect(getPrisma().providerSyncFinding.count({ where: { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT } })).resolves.toBe(0);
  });
});
