/**
 * The voided picks job's handler (#2016): what a run reports to the job runner, over
 * `PredictionService.voidUnplayedGamePicks`.
 */
import { expect } from '@jest/globals';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs';
import { voidUnplayedGamePicksJobHandler } from '../../../packages/core-api/src/modules/selections/void-game-picks-job';

const handlerVoiding = (voidedCount: number, reopenedCount: number) => {
  const asked: string[] = [];
  const handler = voidUnplayedGamePicksJobHandler({
    voidUnplayedGamePicks: async (sportEventId) => {
      asked.push(sportEventId);
      return { voidedCount, reopenedCount };
    },
  });
  return { handler, asked };
};

describe('voidUnplayedGamePicksJobHandler', () => {
  it('reports the picks a run voided as its changes, with the weeks it sent back to draft as its result', async () => {
    const { handler, asked } = handlerVoiding(3, 1);

    await expect(handler({ sportEventId: 'week-9' })).resolves.toEqual({ changedCount: 3, result: { reopenedCount: 1 } });
    expect(asked).toEqual(['week-9']);
  });

  it('discards a run that voided nothing, so a status change that postponed no game leaves no row on Activity', async () => {
    const { handler } = handlerVoiding(0, 0);

    await expect(handler({ sportEventId: 'week-9' })).resolves.toBe(DISCARD_BACKGROUND_JOB);
  });
});
