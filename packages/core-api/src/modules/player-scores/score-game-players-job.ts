/**
 * The job that scores a league's Games again under its composite (#2028): its payload and the
 * handler a rating run's follow-ups collect. Its handler is `GamePlayerScoreService.scoreGames`,
 * which reads the stat rows and profiles as they stand when the job runs. A box score write scores
 * the Games it wrote in its own unit of work instead (#3118), so it queues none of these.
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
});

/**
 * One waiting job per event and set of Games (#2808): a second rating run that asks for the very
 * same scoring before the first job runs queues nothing, since the waiting job reads the stat rows
 * as they stand when it runs. The Games are hashed so a long slate fits the key.
 */
function scoreGamePlayersDedupeKey(payload: { sportEventId: string; sportEventRoundMatchGameIds: readonly string[] }): string {
  const games = createHash('sha256').update(JSON.stringify(payload.sportEventRoundMatchGameIds)).digest('hex');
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
    const payload = { sportLeagueId: event.sportLeagueId, sportEventId, sportEventRoundMatchGameIds: [...sportEventRoundMatchGameIds].sort() };
    return queue.request(BackgroundJobType.SCORE_GAME_PLAYERS, payload, { dedupeKey: scoreGamePlayersDedupeKey(payload) });
  }),
};
