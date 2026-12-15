import { SeasonSlotStatus, SportEventStatus } from '@poolmaster/contract';
import type { AnyStatusMove, StatusMove, StatusMoves } from './status-moves';

/**
 * A sport event's declared status moves (#3160), keyed by the status it is in. `DRAFT` to
 * `SCHEDULED` is the release (#431), which only the release action takes, after its readiness
 * checks. A released event then follows its Season slots (#2013), whichever of the feed or a root
 * admin's slot action moved them. Nothing leaves COMPLETED or CANCELLED. `EventLifecycleService`
 * is the one caller of the move.
 */
export const SPORT_EVENT_STATUS_MOVES = {
  [SportEventStatus.DRAFT]: [SportEventStatus.SCHEDULED, SportEventStatus.CANCELLED],
  [SportEventStatus.SCHEDULED]: [SportEventStatus.IN_PROGRESS, SportEventStatus.CANCELLED],
  [SportEventStatus.IN_PROGRESS]: [SportEventStatus.COMPLETED, SportEventStatus.CANCELLED],
  [SportEventStatus.COMPLETED]: [],
  [SportEventStatus.CANCELLED]: [],
} as const satisfies StatusMoves<SportEventStatus>;

/** The status a sport event is created in: a draft until it is released. */
export const SPORT_EVENT_INITIAL_STATUS = SportEventStatus.DRAFT;

/** A declared move of a sport event's status: into `To`, or any declared move. */
export type SportEventStatusMove<To extends SportEventStatus = SportEventStatus> = To extends SportEventStatus
  ? ([To] extends [AnyStatusMove<typeof SPORT_EVENT_STATUS_MOVES>['to']] ? StatusMove<typeof SPORT_EVENT_STATUS_MOVES, To> : never)
  : never;

/** Statuses an event reaches only once it has started: under way, or over (finished or called off). */
const STARTED_SPORT_EVENT_STATUSES: readonly SportEventStatus[] = [
  SportEventStatus.IN_PROGRESS,
  SportEventStatus.COMPLETED,
  SportEventStatus.CANCELLED,
];

/** Statuses that finish an event: its results are in, or will never come. Nothing moves out of them. */
export const FINISHED_SPORT_EVENT_STATUSES: readonly SportEventStatus[] = [
  SportEventStatus.COMPLETED,
  SportEventStatus.CANCELLED,
];

/** Statuses of an event that is not over: still to release, to start, or under way. */
export const NOT_OVER_SPORT_EVENT_STATUSES: readonly SportEventStatus[] = Object.values(SportEventStatus)
  .filter((status) => !FINISHED_SPORT_EVENT_STATUSES.includes(status));

/** Whether the status says the event has started: under way, finished or called off. */
function isSportEventStatusStarted(status: SportEventStatus): boolean {
  return STARTED_SPORT_EVENT_STATUSES.includes(status);
}

/** Whether the status finishes the event: completed or cancelled. */
export function isSportEventStatusFinished(status: SportEventStatus): boolean {
  return FINISHED_SPORT_EVENT_STATUSES.includes(status);
}

/**
 * Whether the event is past its contest cutoff: its start time has passed, or its status says it
 * has started or been called off. The server and the web both ask this one question (#117, #431).
 * A contest's window with no start yet (a later playoff round not yet scheduled, #2013) has started
 * only once its status says so.
 */
export function hasSportEventStarted(
  event: { status: SportEventStatus; startDate: Date | string | null },
  now: Date,
): boolean {
  if (isSportEventStatusStarted(event.status)) return true;
  if (event.startDate === null) return false;
  const startsAt = typeof event.startDate === 'string' ? Date.parse(event.startDate) : event.startDate.getTime();
  return startsAt <= now.getTime();
}

/** A Season slot as the "has it started" rule reads it: its status (only to leave out a cancelled one), its posted start (null before the sync places one), and whether it is test data. */
export interface SeasonSlotStartTiming {
  status: SeasonSlotStatus;
  startsAt: Date | null;
  isTestData: boolean;
}

/**
 * The one rule for whether a Season slot has started (#2013, #2049, #3010), which a contest's
 * cutoff, a draft that can never open and a release's next slot all read: picks lock at the posted
 * start. A synced slot has started once, not cancelled, its posted start (`startsAt`, its first
 * game's scheduled start) has passed, however late the feed is; the feed's status never decides
 * it, so a slot the feed calls under way early has not started until its posted start. One with no
 * posted start yet is not scheduled, so it has not. The feed keeps `startsAt` current while a game
 * moves before it starts. A test slot is never scheduled by the sync and a root admin moves its
 * event by hand, so it goes by its event's timing. The reads that pick rows by it use the same rule
 * as Prisma filters (`prisma-season-slot-started.ts`).
 */
export function hasSeasonSlotStarted(
  slot: SeasonSlotStartTiming,
  event: { status: SportEventStatus; startDate: Date | string | null },
  now: Date,
): boolean {
  if (slot.isTestData) return hasSportEventStarted(event, now);
  if (slot.status === SeasonSlotStatus.CANCELLED || slot.startsAt === null) return false;
  return slot.startsAt.getTime() <= now.getTime();
}

/**
 * The statuses an event can still take a contest in: released and not yet started (or moved), or a
 * knockout under way for a squares game to come. A finished or called
 * off event never can. Contest setup lists events in these statuses, and they bound what a
 * caller other than a root admin may list (#1348).
 */
export const OFFERABLE_SPORT_EVENT_STATUSES: readonly SportEventStatus[] = [
  SportEventStatus.SCHEDULED,
  SportEventStatus.IN_PROGRESS,
];
