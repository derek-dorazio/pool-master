/**
 * The voided picks jobs' handlers (#2016, #2916): what a run reports to the job runner, over
 * `PredictionService.voidUnplayedGamePicks` and `PredictionService.reopenVoidedEntryWeeks`.
 */
import { expect } from '@jest/globals';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs';
import { reopenVoidedEntryWeeksJobHandler, voidUnplayedGamePicksJobHandler } from '../../../packages/core-api/src/modules/selections/void-game-picks-job';

const handlerVoiding = (voidedCount: number, contestCount: number) => {
  const asked: string[] = [];
  const handler = voidUnplayedGamePicksJobHandler({
    voidUnplayedGamePicks: async (sportEventId) => {
      asked.push(sportEventId);
      return { voidedCount, contestCount };
    },
  });
  return { handler, asked };
};

const handlerReopening = (reopenedCount: number) => {
  const asked: Array<[string, string]> = [];
  const handler = reopenVoidedEntryWeeksJobHandler({
    reopenVoidedEntryWeeks: async (sportEventId, contestId) => {
      asked.push([sportEventId, contestId]);
      return { reopenedCount };
    },
  });
  return { handler, asked };
};

describe('voidUnplayedGamePicksJobHandler', () => {
  it('reports the picks a run voided as its changes, with the contests it queued a reopen for as its result', async () => {
    const { handler, asked } = handlerVoiding(3, 2);

    await expect(handler({ sportEventId: 'week-9' })).resolves.toEqual({ changedCount: 3, result: { contestCount: 2 } });
    expect(asked).toEqual(['week-9']);
  });

  it('discards a run that voided nothing, so a status change that postponed no game leaves no row on Activity', async () => {
    const { handler } = handlerVoiding(0, 0);

    await expect(handler({ sportEventId: 'week-9' })).resolves.toBe(DISCARD_BACKGROUND_JOB);
  });
});

describe('reopenVoidedEntryWeeksJobHandler', () => {
  it('reports the weeks a run sent back to draft as its changes, for the contest the job names', async () => {
    const { handler, asked } = handlerReopening(2);

    await expect(handler({ sportEventId: 'week-9', contestId: 'contest-1' })).resolves.toEqual({ changedCount: 2 });
    expect(asked).toEqual([['week-9', 'contest-1']]);
  });

  it('discards a run that reopened no week, as a run again after its weeks went back to draft does', async () => {
    const { handler } = handlerReopening(0);

    await expect(handler({ sportEventId: 'week-9', contestId: 'contest-1' })).resolves.toBe(DISCARD_BACKGROUND_JOB);
  });
});
