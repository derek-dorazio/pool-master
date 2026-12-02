/**
 * 18.A0 — a pick'em week is its covered slot, not its event, against Postgres. In a league whose
 * regular season is one event over every week (ONE_EVENT grouping), each week is a Season slot of
 * that one event. An entry picks, submits and is judged on each week's own entry row and its own
 * games: submitting week 2 leaves week 1 open, and week 1's picks never touch week 2's.
 */
import { expect } from '@jest/globals';
import { ContestEntryStatus } from '@poolmaster/shared/domain';
import { cleanupTestData, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { GAMES_PER_WEEK, homePicks, predictionService, seedSeasonOfTwoWeeks } from '../season-of-two-weeks';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

describe('a pick\'em week of a season played as one event is its covered slot (18.A0)', () => {
  it('reads each week with only its own games, on its own entry row', async () => {
    const { week1, week2 } = await seedSeasonOfTwoWeeks();

    const [first, second] = await Promise.all([predictionService().getGamePicks(week1.input), predictionService().getGamePicks(week2.input)]);

    expect(first.games.map((game) => game.match.id)).toEqual(week1.games.map((game) => game.id));
    expect(second.games.map((game) => game.match.id)).toEqual(week2.games.map((game) => game.id));
    expect([first.contestSeasonSlotId, second.contestSeasonSlotId]).toEqual([week1.input.contestSeasonSlotId, week2.input.contestSeasonSlotId]);
  });

  it('submits week 2 on its own row while week 1 stays an open draft, and a week 1 save keeps week 2\'s picks and status', async () => {
    const { week1, week2, statuses } = await seedSeasonOfTwoWeeks();
    const service = predictionService();

    await service.saveGamePicks({ ...week2.input, picks: homePicks(week2.games), tiebreakerValue: 41 });
    const submitted = await service.submitGamePicks(week2.input);
    const week1Saved = await service.saveGamePicks({ ...week1.input, picks: homePicks(week1.games), tiebreakerValue: 37 });

    expect(submitted.status).toBe(ContestEntryStatus.SUBMITTED);
    expect(week1Saved).toMatchObject({ status: ContestEntryStatus.DRAFT, pickedCount: GAMES_PER_WEEK, gameCount: GAMES_PER_WEEK });
    await expect(statuses()).resolves.toEqual([ContestEntryStatus.DRAFT, ContestEntryStatus.SUBMITTED]);
    const week2Again = await service.getGamePicks(week2.input);
    expect(week2Again).toMatchObject({ status: ContestEntryStatus.SUBMITTED, pickedCount: GAMES_PER_WEEK, tiebreakerValue: 41 });
  });
});
