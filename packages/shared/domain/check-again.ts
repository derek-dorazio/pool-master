/**
 * When an answer is asked for again (#4095, #4400): the one place that decides it. A client holds no
 * threshold and works out nothing from its own clock: `checkAgainAt` says when, and null says
 * nothing is left to watch for. Each rule is stated on values the caller has already loaded.
 */
import { ContestStatus } from '@poolmaster/contract';
import { hasContestBegun, isContestInSetUp } from './contest-status';

/** When an answer was given and when to read it again, worked out for one request and never kept with it. */
export interface CheckTimes {
  answeredAt: Date;
  checkAgainAt: Date | null;
}

/** How long before its lock a contest is watched (Derek 2026-12-28): until then nothing moves its status on its own. */
const WATCH_BEFORE_LOCK_MS = 30 * 60 * 1000;
/** How often what is watched is read again (Derek 2026-12-28). */
const WATCH_EVERY_MS = 30 * 1000;

/** The first of `times` after `now`: when what shows them next changes. Null when none is ahead. */
export function soonestAfter(now: Date, times: readonly (Date | null)[]): Date | null {
  return times.reduce<Date | null>((soonest, time) => (time !== null && time > now && (soonest === null || time < soonest) ? time : soonest), null);
}

/**
 * When a page should check a contest again: half an hour before its lock while that is still
 * ahead, then every half minute until it is live. Null when there is nothing to watch for: it is
 * live (its leaderboard is read on its own clock) or final, it has no lock yet, or it is still in
 * Set up past its lock, which takes no draft live.
 */
export function contestCheckAgainAt({ status, locksAt }: { status: ContestStatus; locksAt: Date | null }, now: Date): Date | null {
  if (locksAt === null || hasContestBegun({ status })) return null;
  if (isContestInSetUp({ status }) && locksAt <= now) return null;
  const watchedFrom = new Date(locksAt.getTime() - WATCH_BEFORE_LOCK_MS);
  return now < watchedFrom ? watchedFrom : nextWatch(now);
}

/** A leaderboard is read again every half minute while its contest is live, and not on a timer otherwise: a final one no longer changes. */
export function boardCheckTimesOf(contestStatus: ContestStatus, now: Date): CheckTimes {
  return { answeredAt: now, checkAgainAt: contestStatus === ContestStatus.ACTIVE ? nextWatch(now) : null };
}

/** What a pick screen's or a squares board's answer is asked for again by (#4400). */
export interface PicksCheckFacts {
  contestStatus: ContestStatus;
  /** When its picks or claims close as a whole; null while it has no lock. */
  closesAt: Date | null;
  /** Whether its results are saved, so nothing on it moves again. */
  settled: boolean;
  /** Whether other members change what it shows now, at no known moment (boxes being claimed). */
  othersChangeIt: boolean;
  /** Every other time it shows: its games' locks and starts. */
  shownTimes: readonly (Date | null)[];
}

/**
 * When an answer about picks is read again (#4400): at the soonest time it shows that is still
 * ahead, and every half minute while it changes at no known moment: its contest is live, others
 * change it, or an open contest is past its lock and has still to go live. Null once it is settled
 * or its contest is final, and while no time it shows is ahead and nothing else changes it. So
 * `checkAgainAt` is never after a time the answer shows as still to come.
 */
export function picksCheckTimesOf({ contestStatus, closesAt, settled, othersChangeIt, shownTimes }: PicksCheckFacts, now: Date): CheckTimes {
  if (settled || contestStatus === ContestStatus.COMPLETED) return { answeredAt: now, checkAgainAt: null };
  const watched = contestStatus === ContestStatus.ACTIVE || isGoingLive({ contestStatus, closesAt }, now) || othersChangeIt;
  return { answeredAt: now, checkAgainAt: soonestAfter(now, [closesAt, ...shownTimes, watched ? nextWatch(now) : null]) };
}

/** What a squares board's answer is asked for again by (#4400). */
export interface SquaresCheckFacts extends Pick<PicksCheckFacts, 'contestStatus' | 'closesAt' | 'settled'> {
  /** Whether the numbers are drawn, after which no box is claimed or cleared. */
  isDrawn: boolean;
  kickoff: Date | null;
}

/** When a squares board is read again: as an answer about picks, others changing an open board with each box claimed or cleared, and the draw. */
export function squaresCheckTimesOf({ isDrawn, kickoff, ...facts }: SquaresCheckFacts, now: Date): CheckTimes {
  return picksCheckTimesOf({ ...facts, othersChangeIt: facts.contestStatus === ContestStatus.OPEN && !isDrawn, shownTimes: [kickoff] }, now);
}

/** An open contest past its lock, which the job queued for the lock has still to take live. */
function isGoingLive({ contestStatus, closesAt }: Pick<PicksCheckFacts, 'contestStatus' | 'closesAt'>, now: Date): boolean {
  return contestStatus === ContestStatus.OPEN && closesAt !== null && closesAt <= now;
}

function nextWatch(now: Date): Date {
  return new Date(now.getTime() + WATCH_EVERY_MS);
}
