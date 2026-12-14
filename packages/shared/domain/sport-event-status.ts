import { SportEventStatus } from './enums';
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
