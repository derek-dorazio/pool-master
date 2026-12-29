/**
 * The contest status check (#4095): what an open contest page asks to learn that its contest has
 * changed, and when it should ask again. The page holds no threshold of its own: `checkAgainAt`
 * says when, and null says there is nothing left to watch for.
 *
 * A contest goes live by a job queued to run at its lock (`event-contests-job-requests.ts`), with
 * the lifecycle sweep only as its backstop, so a check every half minute sees the change within
 * about one check of the lock.
 */
import { ContestStatus, type ContestRow, type ContestStatusSource, type NamedScheduledGame } from '@poolmaster/shared/domain';
import { readCacheTtlMs, type ReadCache } from '../../core/read-cache';
import { contestCutoff, cutoffFirstStart, cutoffLock } from './entry-window';

/** How long before its lock a contest is watched (Derek 2026-12-28): until then nothing moves its status on its own. */
const WATCH_BEFORE_LOCK_MS = 30 * 60 * 1000;
/** How often it is checked while it is watched (Derek 2026-12-28). */
const WATCH_EVERY_MS = 30 * 1000;

/** What the check keeps of a contest, the same for every viewer: no time worked out from now is kept. */
export interface ContestStatusFacts {
  locksAt: Date | null;
  startsAt: Date | null;
  drawnAt: Date | null;
}

/**
 * The facts with the contest's status and last change as its row has them now, when they were
 * answered and when to ask again, all read or worked out for one request.
 */
export interface ContestStatusCheck extends ContestStatusFacts {
  contestId: string;
  status: ContestStatus;
  updatedAt: Date;
  answeredAt: Date;
  checkAgainAt: Date | null;
}

export type ContestStatusCache = ReadCache<ContestStatusFacts | null>;

/** The TTL from `CONTEST_STATUS_CACHE_TTL_MS`, in milliseconds, else 30 seconds; see `readCacheTtlMs`. */
export function readContestStatusCacheTtlMs(env: NodeJS.ProcessEnv): number {
  return readCacheTtlMs(env, 'CONTEST_STATUS_CACHE_TTL_MS');
}

/**
 * The facts of a contest as `findStatusSourceById` reads it. Its lock and first start are its
 * first event's, by the pick windows' own functions, as `ContestService.findContestTimes` answers
 * them. `squaresGames` holds a squares contest's own Game, and nothing for any other.
 */
export function contestStatusFactsOf(source: ContestStatusSource, squaresGames: readonly NamedScheduledGame[]): ContestStatusFacts {
  const cutoff = contestCutoff(source, source);
  const matches = squaresGames.map(({ match, game }) => ({ scheduledDate: match.scheduledDate, games: [game] }));
  const firstEventId = source.sportEventIds.at(0);
  // A made contest covers a slot of its first event, so that event's own start is never an answer.
  const firstEvent = firstEventId === undefined ? undefined : { id: firstEventId, startDate: null };
  return {
    locksAt: firstEvent === undefined ? null : cutoffLock(cutoff, firstEvent, matches),
    startsAt: firstEvent === undefined ? null : cutoffFirstStart(cutoff, source.coveredSlots, firstEvent, matches),
    drawnAt: source.drawnAt ?? null,
  };
}

/** The check's answer at `now`: the contest's row as read for this request, with the kept facts. */
export function contestStatusCheckOf(contest: Pick<ContestRow, 'id' | 'status' | 'updatedAt'>, facts: ContestStatusFacts, now: Date): ContestStatusCheck {
  const { id: contestId, status, updatedAt } = contest;
  return { contestId, status, updatedAt, ...facts, answeredAt: now, checkAgainAt: contestCheckAgainAt({ status, locksAt: facts.locksAt }, now) };
}

/**
 * When a page should check the contest again: half an hour before its lock while that is still
 * ahead, then every half minute until it is live. Null when there is nothing to watch for: it is
 * live (its leaderboard is read on its own clock) or final, it has no lock yet, or it is still in
 * Set up past its lock, which takes no draft live.
 */
export function contestCheckAgainAt({ status, locksAt }: Pick<ContestStatusCheck, 'status' | 'locksAt'>, now: Date): Date | null {
  if (locksAt === null || status === ContestStatus.ACTIVE || status === ContestStatus.COMPLETED) return null;
  if (status === ContestStatus.DRAFT && locksAt.getTime() <= now.getTime()) return null;
  const watchedFrom = locksAt.getTime() - WATCH_BEFORE_LOCK_MS;
  return new Date(now.getTime() < watchedFrom ? watchedFrom : now.getTime() + WATCH_EVERY_MS);
}
