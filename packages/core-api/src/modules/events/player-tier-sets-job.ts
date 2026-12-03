/**
 * The job that builds a sport league's due player tier sets (#2030): its payload, its request and
 * the handlers that collect it. Its handler is `PlayerTierSetService.buildDue`, which reads the
 * league's events and their slots as they stand when the job runs; a set once built is kept, so
 * the job may run any number of times. One waits per league: the dedupe key holds it.
 */

import { z } from 'zod';
import { BackgroundJobType, SportEventStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const BuildPlayerTierSetsJobPayloadSchema = z.object({
  sportLeagueId: z.string().min(1),
});
export type BuildPlayerTierSetsJobPayload = z.infer<typeof BuildPlayerTierSetsJobPayloadSchema>;

/** The build of one league's due player sets, one waiting at a time. */
function buildPlayerTierSetsRequest(queue: Pick<BackgroundJobQueue, 'request'>, sportLeagueId: string): BackgroundJobRequest {
  return queue.request(BackgroundJobType.BUILD_PLAYER_TIER_SETS, { sportLeagueId }, {
    dedupeKey: `${BackgroundJobType.BUILD_PLAYER_TIER_SETS}:${sportLeagueId}`,
  });
}

/** A released event's first slot is due its player set (plan §8: built at release). */
export const buildPlayerTierSetsOnReleaseHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_STATUS_CHANGED> = {
  key: 'build-player-tier-sets-on-release',
  queues: [BackgroundJobType.BUILD_PLAYER_TIER_SETS],
  when: (event) => event.from === SportEventStatus.DRAFT && event.to === SportEventStatus.SCHEDULED,
  jobs: (event, { queue }) => [buildPlayerTierSetsRequest(queue, event.sportEvent.sportLeagueId)],
};

/**
 * The league's players were rated again, after a slot completed: the slot right after it is due
 * its player set, from ratings as of the slot before (plan §8).
 */
export const buildPlayerTierSetsOnRatingsHandler: DomainEventHandler<typeof DomainEventType.PLAYER_RATINGS_WRITTEN> = {
  key: 'build-player-tier-sets-on-ratings',
  queues: [BackgroundJobType.BUILD_PLAYER_TIER_SETS],
  jobs: (event, { queue }) => [buildPlayerTierSetsRequest(queue, event.sportLeagueId)],
};
