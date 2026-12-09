/**
 * The job that scores a Game's players (#2027): its payload, the request a box score write makes,
 * and the handler that collects it. Its handler is `GamePlayerScoreService.scoreGames`, which
 * reads the stat rows and profiles as they stand when the job runs. One job per event the write
 * changed, naming that event's changed Games.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';
import { BackgroundJobType } from '@poolmaster/shared/domain';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const ScoreGamePlayersJobPayloadSchema = z.object({
  sportLeagueId: z.string().min(1),
  sportEventId: z.string().min(1),
  sportEventRoundMatchGameIds: z.array(z.string().min(1)).min(1),
  /**
   * Of those, the Games a box score read begun after their final wrote (#2670): once scored, each
   * is marked as having its final box score, which a contest picking players settles on.
   */
  finalBoxScoreGameIds: z.array(z.string().min(1)).default([]),
});

/**
 * One waiting job per event and set of Games (#2808): a second write that asks for the very same
 * scoring before the first job runs, such as a box score read again before its scoring job has
 * run, queues nothing, since the waiting job reads the stat rows as they stand when it runs. The
 * Games are hashed so a long slate fits the key.
 */
function scoreGamePlayersDedupeKey(payload: { sportEventId: string; sportEventRoundMatchGameIds: readonly string[]; finalBoxScoreGameIds: readonly string[] }): string {
  const games = createHash('sha256').update(JSON.stringify([payload.sportEventRoundMatchGameIds, payload.finalBoxScoreGameIds])).digest('hex');
  return `${BackgroundJobType.SCORE_GAME_PLAYERS}:${payload.sportEventId}:${games}`;
}

/**
 * A rating run found window Games with stats but no scores under the league's composite (#2028:
 * the composite changed since they were scored), so they are scored under it now.
 */
export const scoreUnscoredRatingGamesHandler: DomainEventHandler<typeof DomainEventType.PLAYER_RATINGS_WRITTEN> = {
  key: 'score-unscored-rating-games',
  queues: [BackgroundJobType.SCORE_GAME_PLAYERS],
  when: (event) => event.unscoredGames.length > 0,
  jobs: (event, { queue }) => event.unscoredGames.map(({ sportEventId, sportEventRoundMatchGameIds }) => {
    const payload = { sportLeagueId: event.sportLeagueId, sportEventId, sportEventRoundMatchGameIds: [...sportEventRoundMatchGameIds].sort(), finalBoxScoreGameIds: [] };
    return queue.request(BackgroundJobType.SCORE_GAME_PLAYERS, payload, { dedupeKey: scoreGamePlayersDedupeKey(payload) });
  }),
};

/**
 * A Game's box score changed, so its players' composite scores are written again; a Game's first
 * box score read since its final is scored too, changed or not, and marked final once scored (#2670).
 */
export const scoreChangedGamePlayersHandler: DomainEventHandler<typeof DomainEventType.GAME_PLAYER_STATS_CHANGED> = {
  key: 'score-changed-game-players',
  queues: [BackgroundJobType.SCORE_GAME_PLAYERS],
  jobs: (event, { queue }) => event.events.flatMap(({ sportEventId, sportEventRoundMatchGameIds, finalBoxScoreGameIds }) => {
    const gameIds = [...new Set([...sportEventRoundMatchGameIds, ...finalBoxScoreGameIds])].sort();
    if (gameIds.length === 0) return [];
    const payload = { sportLeagueId: event.sportLeagueId, sportEventId, sportEventRoundMatchGameIds: gameIds, finalBoxScoreGameIds: [...finalBoxScoreGameIds].sort() };
    return [queue.request(BackgroundJobType.SCORE_GAME_PLAYERS, payload, { dedupeKey: scoreGamePlayersDedupeKey(payload) })];
  }),
};
