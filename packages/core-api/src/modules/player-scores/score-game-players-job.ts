/**
 * The job that scores a Game's players (#2027): its payload, the request a box score write makes,
 * and the handler that collects it. Its handler is `GamePlayerScoreService.scoreGames`, which
 * reads the stat rows and profiles as they stand when the job runs. One job per event the write
 * changed, naming that event's changed Games.
 */

import { z } from 'zod';
import { BackgroundJobType } from '@poolmaster/shared/domain';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const ScoreGamePlayersJobPayloadSchema = z.object({
  sportLeagueId: z.string().min(1),
  sportEventId: z.string().min(1),
  sportEventRoundMatchGameIds: z.array(z.string().min(1)).min(1),
});

/**
 * A rating run found window Games with stats but no scores under the league's composite (#2028:
 * the composite changed since they were scored), so they are scored under it now.
 */
export const scoreUnscoredRatingGamesHandler: DomainEventHandler<typeof DomainEventType.PLAYER_RATINGS_WRITTEN> = {
  key: 'score-unscored-rating-games',
  queues: [BackgroundJobType.SCORE_GAME_PLAYERS],
  when: (event) => event.unscoredGames.length > 0,
  jobs: (event, { queue }) => event.unscoredGames.map(({ sportEventId, sportEventRoundMatchGameIds }) => queue.request(BackgroundJobType.SCORE_GAME_PLAYERS, {
    sportLeagueId: event.sportLeagueId,
    sportEventId,
    sportEventRoundMatchGameIds: [...sportEventRoundMatchGameIds].sort(),
  })),
};

/** A Game's box score changed, so its players' composite scores are written again. */
export const scoreChangedGamePlayersHandler: DomainEventHandler<typeof DomainEventType.GAME_PLAYER_STATS_CHANGED> = {
  key: 'score-changed-game-players',
  queues: [BackgroundJobType.SCORE_GAME_PLAYERS],
  jobs: (event, { queue }) => event.events
    .filter(({ sportEventRoundMatchGameIds }) => sportEventRoundMatchGameIds.length > 0)
    .map(({ sportEventId, sportEventRoundMatchGameIds }) => queue.request(BackgroundJobType.SCORE_GAME_PLAYERS, {
      sportLeagueId: event.sportLeagueId,
      sportEventId,
      sportEventRoundMatchGameIds: [...sportEventRoundMatchGameIds].sort(),
    })),
};
