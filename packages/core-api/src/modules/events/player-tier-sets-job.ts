/**
 * The job that builds a sport league's due player tier sets (#2030): its payload, its request and
 * the handlers that collect it. Its handler is `PlayerTierSetService.buildDue`, which reads the
 * league's slots due a set as they stand when the job runs, and no other; a set once built is kept, so
 * the job may run any number of times. One waits per league and rating slot: the dedupe key holds it.
 */

import { z } from 'zod';
import { BackgroundJobType, SportEventStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';
import { DISCARD_BACKGROUND_JOB, QueuesJobs, RunAgainLater, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { PlayerTierSetService } from './player-tier-set-service';

/** What one player tier set build is built from (#3014). */
const BuildPlayerTierSetsOf = {
  /** The league's first slots (`duePlayerSetSlots`): at an event's release, or after a rating run that rated as of no completed slot. */
  FIRST_SLOTS: 'FIRST_SLOTS',
  /** A rating run's ratings as of a completed slot: the slot right after it is due its set from them. */
  RATINGS: 'RATINGS',
} as const;

export const BuildPlayerTierSetsJobPayloadSchema = z.discriminatedUnion('of', [
  z.object({ of: z.literal(BuildPlayerTierSetsOf.FIRST_SLOTS), sportLeagueId: z.string().min(1) }),
  z.object({
    of: z.literal(BuildPlayerTierSetsOf.RATINGS),
    sportLeagueId: z.string().min(1),
    /** The Season slot the league's ratings are as of: the slot right after it is due its set from them. */
    ratedAsOfSeasonSlotId: z.string().min(1),
    /** When the rating run rated the league (#2688): a set is built only from a run after the rated slot's Games' final box scores were scored. */
    ratedAt: z.iso.datetime(),
  }),
]);
export type BuildPlayerTierSetsJobPayload = z.infer<typeof BuildPlayerTierSetsJobPayloadSchema>;

/**
 * The build of one league's due player sets from one rating run's ratings as of one slot (or of
 * its first slots), one waiting at a time. Each rating run asks for its own (#2688): a build
 * waiting on a slot's final box scores never holds back the build of the rating run those box scores set off.
 */
function buildPlayerTierSetsRequest(queue: JobRequests, payload: BuildPlayerTierSetsJobPayload): BackgroundJobRequest {
  return queue.request(BackgroundJobType.BUILD_PLAYER_TIER_SETS, payload, {
    dedupeKey: payload.of === BuildPlayerTierSetsOf.RATINGS
      ? `${BackgroundJobType.BUILD_PLAYER_TIER_SETS}:${payload.sportLeagueId}:${payload.ratedAsOfSeasonSlotId}:${payload.ratedAt}`
      : `${BackgroundJobType.BUILD_PLAYER_TIER_SETS}:${payload.sportLeagueId}:release`,
  });
}

/** A released event's first slot is due its player set (plan §8: built at release). */
export const buildPlayerTierSetsOnReleaseHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_STATUS_CHANGED> = {
  key: 'build-player-tier-sets-on-release',
  queues: [BackgroundJobType.BUILD_PLAYER_TIER_SETS],
  when: (event) => event.from === SportEventStatus.DRAFT && event.to === SportEventStatus.SCHEDULED,
  jobs: (event, { queue }) => [buildPlayerTierSetsRequest(queue, { of: BuildPlayerTierSetsOf.FIRST_SLOTS, sportLeagueId: event.sportEvent.sportLeagueId })],
};

/**
 * The league's players were rated again, after a slot completed: the slot right after the one the
 * ratings are as of is due its player set (plan §7, §8).
 */
export const buildPlayerTierSetsOnRatingsHandler: DomainEventHandler<typeof DomainEventType.PLAYER_RATINGS_WRITTEN> = {
  key: 'build-player-tier-sets-on-ratings',
  queues: [BackgroundJobType.BUILD_PLAYER_TIER_SETS],
  jobs: (event, { queue }) => [buildPlayerTierSetsRequest(queue, event.asOfSeasonSlotId === null
    ? { of: BuildPlayerTierSetsOf.FIRST_SLOTS, sportLeagueId: event.sportLeagueId }
    : { of: BuildPlayerTierSetsOf.RATINGS, sportLeagueId: event.sportLeagueId, ratedAsOfSeasonSlotId: event.asOfSeasonSlotId, ratedAt: event.ratedAt.toISOString() })],
};

/**
 * The BUILD_PLAYER_TIER_SETS job's handler: builds the league's due sets. A build waiting on its
 * rated slot's final box scores runs again later (#2688); one from ratings taken before them
 * leaves no row, the rating run their scoring set off building instead.
 */
export function buildPlayerTierSetsJobHandler(sets: Pick<PlayerTierSetService, 'buildDue'>) {
  return async (payload: BuildPlayerTierSetsJobPayload): Promise<BackgroundJobAnswer> => {
    const built = payload.of === BuildPlayerTierSetsOf.RATINGS
      ? await sets.buildDue(payload.sportLeagueId, payload.ratedAsOfSeasonSlotId, new Date(payload.ratedAt))
      : await sets.buildDue(payload.sportLeagueId, null);
    const { waiting } = built;
    if (waiting !== null) return new QueuesJobs(waiting.readJobs, () => new RunAgainLater(waiting.recheckAt, `the player tier sets of sport league ${payload.sportLeagueId} wait on final box scores`));
    if (built.ratedBeforeFinalBoxScores) return DISCARD_BACKGROUND_JOB;
    return { changedCount: built.sportEventSlotIds.length, result: { sportEventSlotIds: built.sportEventSlotIds } };
  };
}
