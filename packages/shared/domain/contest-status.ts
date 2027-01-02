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
 * The statuses of a contest that has begun: Live or final. Its picks are revealed slot by slot and
 * it has a leaderboard.
 */
const BEGUN_CONTEST_STATUSES: readonly ContestStatus[] = [ContestStatus.ACTIVE, ContestStatus.COMPLETED];

/** Whether a contest has begun, by its status: Live or final (`BEGUN_CONTEST_STATUSES`). */
export function hasContestBegun(contest: { status: ContestStatus }): boolean {
  return BEGUN_CONTEST_STATUSES.includes(contest.status);
}

/**
 * The statuses in which a contest shows its results: once it has begun, live or final. Its page is then its board, and
 * a board shows its event's field. A drawn contest still Open is not one: its page lists who entered.
 */
export const CONTEST_RESULTS_SHOWN_IN = BEGUN_CONTEST_STATUSES;

/** Whether a contest shows its results rather than who has entered (#4386). */
export function areContestResultsShown(contest: { status: ContestStatus }): boolean {
  return CONTEST_RESULTS_SHOWN_IN.includes(contest.status);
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
  return isContestInSetUp(contest);
}

/** The championship year whose finished contests list this one (#4386): the year it counts toward, once it is final; null until then. */
export function contestHistoryYear(contest: { status: ContestStatus; championshipYear: number }): number | null {
  return contest.status === ContestStatus.COMPLETED ? contest.championshipYear : null;
}

/** How long after its last covered slot started an unopened draft is kept. */
export const ABANDONED_DRAFT_KEPT_DAYS = 90;

/**
 * How long after its slot or Game finished a settle waits for a contest to go live (#2927). Past it
 * a contest still expected to go live is declared failed, "The contest never went live" (#4552):
 * a product value, beside the settle rule.
 */
const GO_LIVE_WAIT_MS = DAY_MS;

/** Whether a contest still has to go live: a settle of a completed slot waits for it, and never takes it live itself (#2927). */
export function isContestStillToGoLive(status: ContestStatus): boolean {
  return CONTEST_GOES_LIVE_FROM.some((from) => from === status);
}

/** When a settle's wait for a contest to go live ends: `GO_LIVE_WAIT_MS` after the slot or Game finished. */
export function goLiveWaitEndsAt(finishedAt: Date): Date {
  return new Date(finishedAt.getTime() + GO_LIVE_WAIT_MS);
}

/** Whether a settle's wait for a contest to go live has reached its end. */
export function hasGoLiveWaitEnded(finishedAt: Date, now: Date): boolean {
  return now.getTime() >= goLiveWaitEndsAt(finishedAt).getTime();
}

/**
 * How long a contest's settle waits on its Games' final box scores (#2670) before it is declared
 * failed, "Final box scores never arrived" (Derek, 01-01; #4552): a product value, beside the settle rule.
 */
const FINAL_BOX_SCORE_WAIT_MS = DAY_MS;

/** When a settle's wait on final box scores ends: `FINAL_BOX_SCORE_WAIT_MS` after it began. */
export function finalBoxScoreWaitEndsAt(waitingSince: Date): Date {
  return new Date(waitingSince.getTime() + FINAL_BOX_SCORE_WAIT_MS);
}
/** How many days a contest stays on League Home's More contests once it is final (#1763), before only My team lists it. */
export const RECENTLY_FINAL_DAYS = 3;

/** How many of a team's newest past contests My team shows before All (#1763). */
export const LATEST_PAST_CONTESTS = 3;

/**
 * Whether a contest's status takes picks: Open, or Live while a later slot is still to lock.
 * Don't use for: whether a slot's picks can change now, which its lock and its league decide too
 * (`slotPicksRefusal`), or whether the contest takes new entries (`areContestEntriesOpen`).
 */
export function doesContestTakePicks(status: ContestStatus): boolean {
  return ACTIVE_LEAGUE_CONTEST_STATUSES.includes(status);
}

/** The statuses of a contest that has not begun: Set up or Open. Its first cutoff takes an open one live and reports a draft that can no longer open. */
export const NOT_BEGUN_CONTEST_STATUSES: readonly ContestStatus[] = [ContestStatus.OPEN, ContestStatus.DRAFT];

/**
 * Whether a contest is still in Set up (#117): its commissioner can change its rules and what it
 * covers, open it, or delete it. Once it opens, members enter against its setup, so it is fixed.
 */
export function isContestInSetUp(contest: { status: ContestStatus }): boolean {
  return contest.status === ContestStatus.DRAFT;
}

/**
 * Whether every member of its league can see a contest (#117): any past Set up. One in Set up is
 * shown only to those who manage the league (`managesLeague`), and to anyone else it does not
 * exist. The one rule for every read that names a contest.
 */
export function isContestVisibleToMembers(contest: { status: ContestStatus }): boolean {
  return !isContestInSetUp(contest);
}

/**
 * Whether a contest's board stands level (#1768): it is Live and nothing has been scored for any of
 * its entries yet, so every entry holds 1st together. A final board with nothing scored crowns
 * nobody, so it does not. `hasScored` says what counts as scored on that board.
 */
export function doesBoardStandLevel<Row>(contest: { status: ContestStatus }, rows: readonly Row[], hasScored: (row: Row) => boolean): boolean {
  return contest.status === ContestStatus.ACTIVE && rows.length > 0 && !rows.some(hasScored);
}
