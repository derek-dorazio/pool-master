/**
 * The job that rates a sport league's players (#2028): its payload, its request, and the handlers
 * that collect it. Its handler is `PlayerRatingService.rateLeague`, which reads the league as it
 * stands when the job runs, so one job waiting per league is enough: the dedupe key holds it.
 */

import { z } from 'zod';
import { BackgroundJobType, SeasonSlotStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const RateLeaguePlayersJobPayloadSchema = z.object({
  sportLeagueId: z.string().min(1),
});

/** The rating job of one league, one waiting at a time. */
export function rateLeaguePlayersRequest(queue: Pick<BackgroundJobQueue, 'request'>, sportLeagueId: string): BackgroundJobRequest {
  return queue.request(BackgroundJobType.RATE_LEAGUE_PLAYERS, { sportLeagueId }, {
    dedupeKey: `${BackgroundJobType.RATE_LEAGUE_PLAYERS}:${sportLeagueId}`,
  });
}

/**
 * A Season slot that is not test data completed, so its Games join the rating windows. A league
 * with no rating profile is skipped by the job itself, which reads the league.
 */
export const rateLeagueOnSlotCompletedHandler: DomainEventHandler<typeof DomainEventType.SEASON_SLOT_STATUS_CHANGED> = {
  key: 'rate-league-on-slot-completed',
  queues: [BackgroundJobType.RATE_LEAGUE_PLAYERS],
  when: (event) => event.to === SeasonSlotStatus.COMPLETED && !event.isTestSlot,
  jobs: (event, { queue }) => [rateLeaguePlayersRequest(queue, event.sportLeagueId)],
};

/** A player field was built or changed, so its players' ratings are brought up to date for it. */
export const rateLeagueOnPlayerFieldRowsHandler: DomainEventHandler<typeof DomainEventType.PLAYER_FIELD_ROWS_WRITTEN> = {
  key: 'rate-league-on-player-field-rows',
  queues: [BackgroundJobType.RATE_LEAGUE_PLAYERS],
  jobs: (event, { queue }) => [rateLeaguePlayersRequest(queue, event.sportLeagueId)],
};

/**
 * Games a rating window may hold were scored: a stat correction, or the scoring a rating run asked
 * for after the league's composite changed. Scores of Games still being played re-rate nothing.
 */
export const rateLeagueOnScoresWrittenHandler: DomainEventHandler<typeof DomainEventType.GAME_PLAYER_SCORES_WRITTEN> = {
  key: 'rate-league-on-scores-written',
  queues: [BackgroundJobType.RATE_LEAGUE_PLAYERS],
  when: (event) => event.inRatingWindow,
  jobs: (event, { queue }) => [rateLeaguePlayersRequest(queue, event.sportLeagueId)],
};
