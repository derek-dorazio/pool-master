/**
 * The job that reads the box scores a sport league's rating windows are missing (#2029): its
 * payload, its request, and the handler that collects it. One waits per league: the dedupe key
 * holds it. Each run reads one event's Games and queues the next run, carrying the Games already
 * asked for, so a Game its provider never answers for is asked once in a backfill, not again. The
 * last run rates the league again only when the backfill wrote stat rows, so a rating that still
 * finds a Game missing starts no new round for nothing.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest, type ProviderCode } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const BackfillRatingBoxScoresJobPayloadSchema = z.object({
  sportLeagueId: z.string().min(1),
  /** The Games earlier runs of this backfill asked its provider for. */
  askedGameIds: z.array(z.string().min(1)),
  /** The stat rows earlier runs wrote: the league is rated again at the end only when some were. */
  rowsWritten: z.number().int().min(0),
});
export type BackfillRatingBoxScoresJobPayload = z.infer<typeof BackfillRatingBoxScoresJobPayloadSchema>;

/** The backfill of one league, one waiting at a time, keyed to the provider whose box scores it reads. */
export function backfillRatingBoxScoresRequest(
  queue: Pick<BackgroundJobQueue, 'request'>,
  payload: BackfillRatingBoxScoresJobPayload,
  options: { providerCode: ProviderCode; runAt?: Date },
): BackgroundJobRequest {
  return queue.request(BackgroundJobType.BACKFILL_RATING_BOX_SCORES, { ...payload, askedGameIds: [...payload.askedGameIds].sort() }, {
    ...options,
    dedupeKey: `${BackgroundJobType.BACKFILL_RATING_BOX_SCORES}:${payload.sportLeagueId}`,
  });
}

/**
 * A rating run found window Games with no stat rows in a league its provider syncs: their box
 * scores are read, and the league rated again once they are in.
 */
export const backfillRatingBoxScoresHandler: DomainEventHandler<typeof DomainEventType.PLAYER_RATINGS_WRITTEN> = {
  key: 'backfill-rating-box-scores',
  queues: [BackgroundJobType.BACKFILL_RATING_BOX_SCORES],
  when: (event) => event.missingHistoryProviderCode !== null,
  jobs: (event, { queue }) => (event.missingHistoryProviderCode === null
    ? []
    : [backfillRatingBoxScoresRequest(queue, { sportLeagueId: event.sportLeagueId, askedGameIds: [], rowsWritten: 0 }, { providerCode: event.missingHistoryProviderCode })]),
};
