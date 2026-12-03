/**
 * The job that settles the squares contests played on one Game once it is decided: its result is
 * in, a quarter score a contest waited for is entered after it, or it was cancelled (#711, #2019).
 * The write that decides the Game, an admin's result or the provider's score sync, writes it in
 * its transaction. Its handler is EventLifecycleService.settleFinishedGameContests, which settles
 * through ContestSettlementService.settleFinishedGame.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const SettleGameContestsJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
  sportEventRoundMatchGameId: z.string().min(1),
  /** When the contests settle: the moment the Game was decided. */
  completedAt: z.iso.datetime(),
});
export type SettleGameContestsJobPayload = z.infer<typeof SettleGameContestsJobPayloadSchema>;

/**
 * The job for one Game just decided. Its dedupe key holds one such job per Game still waiting for
 * its first try, so a result saved and then corrected before it runs queues one; the job reads the
 * Game as it then stands, and settles at the first save's time. A Game whose result was cleared
 * before the job runs settles nothing.
 */
export function settleGameContestsJob(
  jobs: Pick<BackgroundJobQueue, 'request'>,
  sportEventId: string,
  sportEventRoundMatchGameId: string,
  completedAt: Date,
): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.SETTLE_GAME_CONTESTS, { sportEventId, sportEventRoundMatchGameId, completedAt: completedAt.toISOString() }, {
    dedupeKey: `${BackgroundJobType.SETTLE_GAME_CONTESTS}:${sportEventRoundMatchGameId}`,
  });
}

/**
 * The squares contests played on a decided Game settle now, while its slot or event may have
 * days or weeks to run (#711, #2019), in a job written with the Game, so a request never loops over an
 * event's contests. An admin's result and a provider's score sync queue it alike (#1954).
 */
export const settleDecidedGameContestsHandler: DomainEventHandler<typeof DomainEventType.MATCH_GAME_DECIDED> = {
  key: 'settle-decided-game-contests',
  queues: [BackgroundJobType.SETTLE_GAME_CONTESTS],
  jobs: (event, { queue }) => [settleGameContestsJob(queue, event.sportEventId, event.sportEventRoundMatchGameId, event.decidedAt)],
};
