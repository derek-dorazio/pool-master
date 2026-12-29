import { ContestStatus } from '@poolmaster/contract';
import { fromsInto, type AnyStatusMove, type StatusMove, type StatusMoves } from './status-moves';

/**
 * A contest's declared status moves (#3160), keyed by the status it is in. Its commissioner opens
 * a draft; its first covered slot's cutoff takes an open contest live; settlement completes an
 * open or a live one. A draft leaves only by being opened or deleted, and nothing leaves
 * COMPLETED. `ContestLifecycle` is the one caller of the move.
 */
export const CONTEST_STATUS_MOVES = {
  [ContestStatus.DRAFT]: [ContestStatus.OPEN],
  [ContestStatus.OPEN]: [ContestStatus.ACTIVE, ContestStatus.COMPLETED],
  [ContestStatus.ACTIVE]: [ContestStatus.COMPLETED],
  [ContestStatus.COMPLETED]: [],
} as const satisfies StatusMoves<ContestStatus>;

/** The status a contest is created in. */
export const CONTEST_INITIAL_STATUS = ContestStatus.DRAFT;

/** A declared move of a contest's status: into `To`, or any declared move. */
export type ContestStatusMove<To extends ContestStatus = ContestStatus> = To extends ContestStatus
  ? ([To] extends [AnyStatusMove<typeof CONTEST_STATUS_MOVES>['to']] ? StatusMove<typeof CONTEST_STATUS_MOVES, To> : never)
  : never;

/** The statuses a contest goes live from. */
export const CONTEST_GOES_LIVE_FROM = fromsInto(CONTEST_STATUS_MOVES, ContestStatus.ACTIVE);

/** The statuses settlement completes a contest from. */
export const CONTEST_SETTLES_FROM = fromsInto(CONTEST_STATUS_MOVES, ContestStatus.COMPLETED);

/**
 * The statuses of a contest the league has running: Open or Live. It counts for a league's
 * `activeContestCount` in the root admin's customer list, takes picks, is told of event changes and keeps its events synced. DRAFT
 * is not one (#117): a draft is the commissioner's private setup, not a contest the league has.
 */
export const ACTIVE_LEAGUE_CONTEST_STATUSES: readonly ContestStatus[] = [
  ContestStatus.OPEN,
  ContestStatus.ACTIVE,
];

/** The statuses of a contest not yet final: Set up, Open or Live. */
export const UNFINISHED_CONTEST_STATUSES: readonly ContestStatus[] = [ContestStatus.DRAFT, ...ACTIVE_LEAGUE_CONTEST_STATUSES];
