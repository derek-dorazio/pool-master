/**
 * The jobs that void the picks on one event's games the feed postponed or moved to another slot
 * (#2016), and that send each contest's weeks the void left short back to draft (#2916): their
 * payloads, and the handlers that collect them. The void job's handler is
 * `PredictionService.voidUnplayedGamePicks`, which reads the event's games as they stand when the
 * job runs and queues one reopen job per contest it voided in, with the void. The reopen job's is
 * `PredictionService.reopenVoidedEntryWeeks`. Each dedupe key holds one such job waiting, so a
 * burst of writes queues one.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const VoidUnplayedGamePicksJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});

export const ReopenVoidedEntryWeeksJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
  contestId: z.string().min(1),
});

/** The job voiding the event's unplayed games' picks, due at once. */
function voidUnplayedGamePicksJob(jobs: Pick<BackgroundJobQueue, 'request'>, sportEventId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.VOID_UNPLAYED_GAME_PICKS, { sportEventId }, {
    dedupeKey: `${BackgroundJobType.VOID_UNPLAYED_GAME_PICKS}:${sportEventId}`,
  });
}

/** The job reopening one contest's weeks a void on the event left short, due at once. */
function reopenVoidedEntryWeeksJob(jobs: Pick<BackgroundJobQueue, 'request'>, sportEventId: string, contestId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.REOPEN_VOIDED_ENTRY_WEEKS, { sportEventId, contestId }, {
    dedupeKey: `${BackgroundJobType.REOPEN_VOIDED_ENTRY_WEEKS}:${sportEventId}:${contestId}`,
  });
}

/** A game postponed, or moved out of the event to another week, leaves its picks with nothing to win: they are voided. */
export const voidUnplayedGamePicksHandler: DomainEventHandler<typeof DomainEventType.GAMES_POSTPONED_OR_MOVED> = {
  key: 'void-unplayed-game-picks',
  queues: [BackgroundJobType.VOID_UNPLAYED_GAME_PICKS],
  jobs: (event, { queue }) => [voidUnplayedGamePicksJob(queue, event.sportEventId)],
};

/** A void of a contest's picks may leave its submitted weeks short: the contest's own job sends them back to draft. */
export const reopenVoidedEntryWeeksHandler: DomainEventHandler<typeof DomainEventType.GAME_PICKS_VOIDED> = {
  key: 'reopen-voided-entry-weeks',
  queues: [BackgroundJobType.REOPEN_VOIDED_ENTRY_WEEKS],
  jobs: (event, { queue }) => [reopenVoidedEntryWeeksJob(queue, event.sportEventId, event.contestId)],
};

/**
 * The void job's handler over `PredictionService.voidUnplayedGamePicks`: a run that voided nothing, as most do after a
 * status change that postponed nothing, is discarded and leaves no row on Activity.
 */
export function voidUnplayedGamePicksJobHandler(predictions: { voidUnplayedGamePicks(sportEventId: string): Promise<{ voidedCount: number; contestCount: number }> }) {
  return async (payload: z.infer<typeof VoidUnplayedGamePicksJobPayloadSchema>): Promise<BackgroundJobAnswer> => {
    const { voidedCount, contestCount } = await predictions.voidUnplayedGamePicks(payload.sportEventId);
    return voidedCount === 0 ? DISCARD_BACKGROUND_JOB : { changedCount: voidedCount, result: { contestCount } };
  };
}

/** The reopen job's handler over `PredictionService.reopenVoidedEntryWeeks`: a run that reopened no week is discarded. */
export function reopenVoidedEntryWeeksJobHandler(predictions: { reopenVoidedEntryWeeks(sportEventId: string, contestId: string): Promise<{ reopenedCount: number }> }) {
  return async (payload: z.infer<typeof ReopenVoidedEntryWeeksJobPayloadSchema>): Promise<BackgroundJobAnswer> => {
    const { reopenedCount } = await predictions.reopenVoidedEntryWeeks(payload.sportEventId, payload.contestId);
    return reopenedCount === 0 ? DISCARD_BACKGROUND_JOB : { changedCount: reopenedCount };
  };
}
