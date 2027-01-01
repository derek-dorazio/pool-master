/**
 * The job that crowns cups and watches crowned ones (#2036, #4542, plan §9c *Cup crowning*): its
 * payloads, the requests, and the handlers that collect them. A cup crowns once every slot it covers has
 * finished (a cancelled slot counts as finished), an all-slots cup's Season has its schedule stated
 * complete (#2644), and every contest it counts is final, so a slot finishing, a Season stated
 * complete and a contest going final are the three writes that can crown one; a contest's results
 * corrected is the one that can leave a crowned cup behind them. Each of the four queues a run that
 * touches no cup itself: it queues one run per cup it reaches, so one cup waiting or failing never
 * holds another (#2915, #4542). A cup's run does what the cup's own state calls for
 * (`CupCrowningService.crownDueCups`), and its payload never says what queued it.
 */

import { z } from 'zod';
import { BackgroundJobType, ContestStatus, isSlotStatusSettled, SeasonScheduleState, type BackgroundJobRequest, type Cup } from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

/** What one crowning run looks at. */
export const CrownDueCupsOf = {
  /** The cups that count a contest, open or crowned, after it went final or was corrected: one CUP run is queued for each. */
  CONTEST: 'CONTEST',
  /** The open cups that cover a Season slot, of every league, after it finished: one CUP run is queued for each. */
  SEASON_SLOT: 'SEASON_SLOT',
  /** One cup: crowned when due, looked at again when its hold ends, or, once crowned, its finding raised or resolved as a correction leaves it. */
  CUP: 'CUP',
  /** The open all-slots cups of a Season, of every league, after its schedule was stated complete (#2644): one CUP run is queued for each. */
  SEASON: 'SEASON',
} as const;
export type CrownDueCupsOf = (typeof CrownDueCupsOf)[keyof typeof CrownDueCupsOf];

export const CrownDueCupsJobPayloadSchema = z.discriminatedUnion('of', [
  z.object({ of: z.literal(CrownDueCupsOf.CONTEST), contestId: z.string().min(1) }),
  z.object({ of: z.literal(CrownDueCupsOf.SEASON_SLOT), sportLeagueId: z.string().min(1), seasonSlotId: z.string().min(1) }),
  z.object({ of: z.literal(CrownDueCupsOf.CUP), sportLeagueId: z.string().min(1), cupId: z.string().min(1) }),
  z.object({ of: z.literal(CrownDueCupsOf.SEASON), sportLeagueId: z.string().min(1), sportLeagueSeasonId: z.string().min(1) }),
]);
export type CrownDueCupsJobPayload = z.infer<typeof CrownDueCupsJobPayloadSchema>;

/** A contest gone final can be the last one its cups wait on. */
export const crownContestCupsHandler: DomainEventHandler<typeof DomainEventType.CONTEST_STATUS_CHANGED> = {
  key: 'crown-contest-cups',
  queues: [BackgroundJobType.CROWN_DUE_CUPS],
  when: (event) => event.to === ContestStatus.COMPLETED,
  jobs: (event, { queue }) => [contestCupsJob(queue, event.contest.id)],
};

/**
 * A Season slot finished (completed or cancelled) can be the last one its cups wait on. A test slot
 * never is: no cup waits on one. A job, since it reaches every league's cups on the Season.
 */
export const crownSlotCupsHandler: DomainEventHandler<typeof DomainEventType.SEASON_SLOT_STATUS_CHANGED> = {
  key: 'crown-slot-cups',
  queues: [BackgroundJobType.CROWN_DUE_CUPS],
  when: (event) => !event.isTestSlot && isSlotStatusSettled(event.to),
  jobs: (event, { queue }) => [queue.request(
    BackgroundJobType.CROWN_DUE_CUPS,
    { of: CrownDueCupsOf.SEASON_SLOT, sportLeagueId: event.sportLeagueId, seasonSlotId: event.seasonSlotId },
    { dedupeKey: `${BackgroundJobType.CROWN_DUE_CUPS}:${CrownDueCupsOf.SEASON_SLOT}:${event.seasonSlotId}` },
  )],
};

/**
 * A Season whose schedule was stated complete (#2644) can crown its all-slots cups, whose last slot
 * may have finished before. A job, since it reaches every league's cups on the Season.
 */
export const crownSeasonCupsHandler: DomainEventHandler<typeof DomainEventType.SEASON_SCHEDULE_STATE_CHANGED> = {
  key: 'crown-season-cups',
  queues: [BackgroundJobType.CROWN_DUE_CUPS],
  when: (event) => event.to === SeasonScheduleState.COMPLETE,
  jobs: (event, { queue }) => [queue.request(
    BackgroundJobType.CROWN_DUE_CUPS,
    { of: CrownDueCupsOf.SEASON, sportLeagueId: event.sportLeagueId, sportLeagueSeasonId: event.sportLeagueSeasonId },
    { dedupeKey: `${BackgroundJobType.CROWN_DUE_CUPS}:${CrownDueCupsOf.SEASON}:${event.sportLeagueSeasonId}` },
  )],
};

/**
 * A contest whose results were corrected can be one a crowned cup counts: each of its cups' own runs
 * looks (#4542), and a cup still open crowns on the corrected results once it is due.
 */
export const checkCorrectedContestCupsHandler: DomainEventHandler<typeof DomainEventType.CONTEST_RESULTS_CORRECTED> = {
  key: 'check-corrected-contest-cups',
  queues: [BackgroundJobType.CROWN_DUE_CUPS],
  jobs: (event, { queue }) => [contestCupsJob(queue, event.contestId)],
};

/** A contest's run over the cups that count it: waiting only while that contest's run waits. */
function contestCupsJob(jobs: JobRequests, contestId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.CROWN_DUE_CUPS, { of: CrownDueCupsOf.CONTEST, contestId }, {
    dedupeKey: `${BackgroundJobType.CROWN_DUE_CUPS}:${CrownDueCupsOf.CONTEST}:${contestId}`,
  });
}

/** One cup's crowning run, queued by its contest's, slot's or Season's run (#2915, #4542): waiting only while that cup's run waits. */
export function crownCupJob(jobs: JobRequests, cup: Pick<Cup, 'id' | 'sportLeagueId'>): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.CROWN_DUE_CUPS, { of: CrownDueCupsOf.CUP, sportLeagueId: cup.sportLeagueId, cupId: cup.id }, {
    dedupeKey: `${BackgroundJobType.CROWN_DUE_CUPS}:${CrownDueCupsOf.CUP}:${cup.id}`,
  });
}

/**
 * A held cup's next look, at the end of its hold (#4542). Under a key of its own: however many
 * contests go final meanwhile, one look waits for the cup, and it never stands in the way of the
 * run (`crownCupJob`) that crowns the cup at once.
 */
export function heldCupLookJob(jobs: JobRequests, cup: Pick<Cup, 'id' | 'sportLeagueId'>, runAt: Date): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.CROWN_DUE_CUPS, { of: CrownDueCupsOf.CUP, sportLeagueId: cup.sportLeagueId, cupId: cup.id }, {
    dedupeKey: `${BackgroundJobType.CROWN_DUE_CUPS}:CUP_HOLD:${cup.id}`,
    runAt,
  });
}
