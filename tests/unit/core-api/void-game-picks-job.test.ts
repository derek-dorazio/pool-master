/**
 * The voided picks job's handler (#2016): what a run reports to the job runner, over
 * `PredictionService.voidUnplayedGamePicks`.
 */
import { expect } from '@jest/globals';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs';
import { voidUnplayedGamePicksJobHandler } from '../../../packages/core-api/src/modules/selections/void-game-picks-job';

const handlerVoiding = (voidedCount: number, reopenedCount: number) => {
  const asked: string[] = [];
  const leases: unknown[] = [];
  const handler = voidUnplayedGamePicksJobHandler({
    voidUnplayedGamePicks: async (sportEventId, lease) => {
      asked.push(sportEventId);
      leases.push(lease);
      return { voidedCount, reopenedCount };
    },
  });
  return { handler, asked, leases };
};

const context = { renewLease: async () => true };

describe('voidUnplayedGamePicksJobHandler', () => {
  it('reports the picks a run voided as its changes, with the weeks it sent back to draft as its result', async () => {
    const { handler, asked } = handlerVoiding(3, 1);

    await expect(handler({ sportEventId: 'week-9' }, context)).resolves.toEqual({ changedCount: 3, result: { reopenedCount: 1 } });
    expect(asked).toEqual(['week-9']);
  });

  it('hands the run its job lease, so a long run of reopened weeks can renew it and stop when another try takes the job', async () => {
    const { handler, leases } = handlerVoiding(3, 1);

    await handler({ sportEventId: 'week-9' }, context);
    expect(leases).toEqual([context]);
  });

  it('discards a run that voided nothing, so a status change that postponed no game leaves no row on Activity', async () => {
    const { handler } = handlerVoiding(0, 0);

    await expect(handler({ sportEventId: 'week-9' }, context)).resolves.toBe(DISCARD_BACKGROUND_JOB);
  });
});
