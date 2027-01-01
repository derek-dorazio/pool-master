import { ContestStatus } from '@poolmaster/contract';
import { fromsInto, type AnyStatusMove, type StatusMove, type StatusMoves } from './status-moves';
import { DAY_MS } from './durations';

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

/** The statuses a commissioner opens a contest to the league from. */
const CONTEST_OPENS_FROM = fromsInto(CONTEST_STATUS_MOVES, ContestStatus.OPEN);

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

/**
 * The statuses in which a contest shows its results: live or final. Its page is then its board, and
 * a board shows its event's field. A drawn contest still Open is not one: its page lists who entered.
 */
export const CONTEST_RESULTS_SHOWN_IN = [ContestStatus.ACTIVE, ContestStatus.COMPLETED] as const satisfies readonly ContestStatus[];

/** Whether a contest shows its results rather than who has entered (#4386). */
export function areContestResultsShown(contest: { status: ContestStatus }): boolean {
  return CONTEST_RESULTS_SHOWN_IN.some((status) => status === contest.status);
}

/**
 * Whether a contest is at the stage it is opened to the league from (#4386): the rule `openContest`
 * refuses by with CONTEST_NOT_DRAFT, and what a contest's answer says as `canOpen`.
 * Don't use for: what else holds an opening back now. That is the managed contest's `openBlockedBy`.
 */
export function canOpenContest(contest: { status: ContestStatus }): boolean {
  return CONTEST_OPENS_FROM.some((status) => status === contest.status);
}

/**
 * Whether a contest can be deleted (#4386): in Set up only, since from Open on members enter it. The
 * rule `deleteContest` refuses by, and what a contest's answer says as `canDelete`.
 */
export function canDeleteContest(contest: { status: ContestStatus }): boolean {
  return contest.status === ContestStatus.DRAFT;
}

/** The championship year whose finished contests list this one (#4386): the year it counts toward, once it is final; null until then. */
export function contestHistoryYear(contest: { status: ContestStatus; championshipYear: number }): number | null {
  return contest.status === ContestStatus.COMPLETED ? contest.championshipYear : null;
}

/** How long after its last covered slot started an unopened draft is kept. */
export const ABANDONED_DRAFT_KEPT_DAYS = 90;

/** How long after its slot or Game finished a settle job waits for its contests to go live before it gives up (#2927). */
export const GO_LIVE_WAIT_MS = DAY_MS;
