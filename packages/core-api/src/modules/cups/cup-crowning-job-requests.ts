/**
 * The jobs that crown cups and watch crowned ones (#2036, plan §9c *Cup crowning*): their payloads,
 * the requests, and the handlers that collect them. A cup crowns once every slot it covers has
 * finished (a cancelled slot counts as finished) and every contest it counts is final, so a slot
 * finishing and a contest going final are the two writes that can crown one. Each job reads the
 * cups as they stand when it runs and crowns each at most once (`CupCrowningService.crownDueCups`). A
 * root admin's Re-settle of a contest a crowned cup counts raises a finding; the cup stays as crowned.
 */

import { z } from 'zod';
import { BackgroundJobType, ContestStatus, isSlotStatusSettled } from '@poolmaster/shared/domain';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

/** What one crowning run looks at. */
export const CrownDueCupsOf = {
  /** The open cups that count a contest, after it went final. */
  CONTEST: 'CONTEST',
  /** The open cups that cover a Season slot, of every league, after it finished. */
  SEASON_SLOT: 'SEASON_SLOT',
} as const;
export type CrownDueCupsOf = (typeof CrownDueCupsOf)[keyof typeof CrownDueCupsOf];

export const CrownDueCupsJobPayloadSchema = z.discriminatedUnion('of', [
  z.object({ of: z.literal(CrownDueCupsOf.CONTEST), contestId: z.string().min(1) }),
  z.object({ of: z.literal(CrownDueCupsOf.SEASON_SLOT), sportLeagueId: z.string().min(1), seasonSlotId: z.string().min(1) }),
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
