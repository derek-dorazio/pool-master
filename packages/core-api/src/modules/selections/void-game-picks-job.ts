/**
 * The job that voids the picks on one event's games the feed postponed or moved to another slot
 * (#2016): its payload, and the handlers that collect it. Its handler is
 * `PredictionService.voidUnplayedGamePicks`, which reads the event's games as they stand when the
 * job runs. The dedupe key holds one such job waiting per event, so a burst of writes queues one.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import type { BackgroundJobContext } from '../background-jobs/background-job-runner';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const VoidUnplayedGamePicksJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});

/** The job voiding the event's unplayed games' picks, due at once. */
function voidUnplayedGamePicksJob(jobs: Pick<BackgroundJobQueue, 'request'>, sportEventId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.VOID_UNPLAYED_GAME_PICKS, { sportEventId }, {
    dedupeKey: `${BackgroundJobType.VOID_UNPLAYED_GAME_PICKS}:${sportEventId}`,
  });
}

/** A game postponed, or moved out of the event to another week, leaves its picks with nothing to win: they are voided. */
export const voidUnplayedGamePicksHandler: DomainEventHandler<typeof DomainEventType.GAMES_POSTPONED_OR_MOVED> = {
  key: 'void-unplayed-game-picks',
  queues: [BackgroundJobType.VOID_UNPLAYED_GAME_PICKS],
  jobs: (event, { queue }) => [voidUnplayedGamePicksJob(queue, event.sportEventId)],
};

/**
 * The job's handler over `PredictionService.voidUnplayedGamePicks`: a run that voided nothing and reopened no week, as
 * most do after a status change that postponed nothing, is discarded and leaves no row on Activity.
 */
export function voidUnplayedGamePicksJobHandler(predictions: { voidUnplayedGamePicks(sportEventId: string, lease: Pick<BackgroundJobContext, 'renewLease'>): Promise<{ voidedCount: number; reopenedCount: number }> }) {
  return async (payload: z.infer<typeof VoidUnplayedGamePicksJobPayloadSchema>, context: Pick<BackgroundJobContext, 'renewLease'>): Promise<BackgroundJobAnswer> => {
    const { voidedCount, reopenedCount } = await predictions.voidUnplayedGamePicks(payload.sportEventId, context);
    return voidedCount === 0 && reopenedCount === 0 ? DISCARD_BACKGROUND_JOB : { changedCount: voidedCount, result: { reopenedCount } };
  };
}
