/**
 * The jobs that crown cups and watch crowned ones (#2036, plan §9c *Cup crowning*): their payloads,
 * the requests, and the handlers that collect them. A cup crowns once every slot it covers has
 * finished (a cancelled slot counts as finished), an all-slots cup's Season has its schedule stated
 * complete (#2644), and every contest it counts is final, so a slot finishing, a Season stated
 * complete and a contest going final are the three writes that can crown one. Each job reads the
 * cups as they stand when it runs and crowns each at most once (`CupCrowningService.crownDueCups`).
 * Cups are office leagues', so a slot's run crowns none itself: it queues one run per cup it covers
 * (#2915), and one league's cup waiting or failing never holds another's. A root admin's Re-settle
 * of a contest a crowned cup counts raises a finding; the cup stays as crowned.
 */

import { z } from 'zod';
import { BackgroundJobType, ContestStatus, isSlotStatusSettled, SeasonScheduleState, type BackgroundJobRequest, type Cup } from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

/** What one crowning run looks at. */
export const CrownDueCupsOf = {
  /** The open cups that count a contest, after it went final. */
  CONTEST: 'CONTEST',
  /** The open cups that cover a Season slot, of every league, after it finished: one CUP run is queued for each. */
  SEASON_SLOT: 'SEASON_SLOT',
  /** One cup, queued by its slot's run: crowned when due, else looked at again when its hold ends. */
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

export const FlagCrownedCupCorrectionJobPayloadSchema = z.object({
  contestId: z.string().min(1),
  seasonSlotId: z.string().min(1),
});
export type FlagCrownedCupCorrectionJobPayload = z.infer<typeof FlagCrownedCupCorrectionJobPayloadSchema>;

/**
 * How long after a cup's last covered slot ends its counted contests have to go final before the
 * cup raises CUP_WAITING_ON_CONTEST (#2036): a contest settles minutes after its last event, so
 * two days means something is stuck, not slow.
 */
export const CUP_CROWNING_GRACE_MS = 2 * 24 * 60 * 60 * 1000;

/** A contest gone final can be the last one its cups wait on. */
export const crownContestCupsHandler: DomainEventHandler<typeof DomainEventType.CONTEST_STATUS_CHANGED> = {
  key: 'crown-contest-cups',
  queues: [BackgroundJobType.CROWN_DUE_CUPS],
  when: (event) => event.to === ContestStatus.COMPLETED,
  jobs: (event, { queue }) => [queue.request(BackgroundJobType.CROWN_DUE_CUPS, { of: CrownDueCupsOf.CONTEST, contestId: event.contest.id }, {
    dedupeKey: `${BackgroundJobType.CROWN_DUE_CUPS}:${CrownDueCupsOf.CONTEST}:${event.contest.id}`,
  })],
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

/** A Re-settled contest that a crowned cup counts raises a finding: the job reads which cups. */
export const flagCrownedCupCorrectionHandler: DomainEventHandler<typeof DomainEventType.CONTEST_RESULTS_CORRECTED> = {
  key: 'flag-crowned-cup-correction',
  queues: [BackgroundJobType.FLAG_CROWNED_CUP_CORRECTION],
  jobs: (event, { queue }) => [queue.request(
    BackgroundJobType.FLAG_CROWNED_CUP_CORRECTION,
    { contestId: event.contestId, seasonSlotId: event.seasonSlotId },
    { dedupeKey: `${BackgroundJobType.FLAG_CROWNED_CUP_CORRECTION}:${event.resettleJobId}:${event.contestId}` },
  )],
};

/** One cup's crowning run, queued by its slot's run (#2915): waiting only while that cup's run waits. */
export function crownCupJob(jobs: JobRequests, cup: Pick<Cup, 'id' | 'sportLeagueId'>): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.CROWN_DUE_CUPS, { of: CrownDueCupsOf.CUP, sportLeagueId: cup.sportLeagueId, cupId: cup.id }, {
    dedupeKey: `${BackgroundJobType.CROWN_DUE_CUPS}:${CrownDueCupsOf.CUP}:${cup.id}`,
  });
}
