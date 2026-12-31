/**
 * The contest status check (#4095): what an open contest page asks to learn that its contest has
 * changed, and when it should ask again. The page holds no threshold of its own: `checkAgainAt`
 * says when, by the domain's rule (`contestCheckAgainAt`), and null says there is nothing left to
 * watch for.
 *
 * A contest goes live by a job queued to run at its lock (`event-contests-job-requests.ts`), with
 * the lifecycle sweep only as its backstop, so a check every half minute sees the change within
 * about one check of the lock.
 */
import { contestCheckAgainAt, startingSlotOf, type CheckTimes, type ContestRow, type ContestStatus, type ContestStatusSource } from '@poolmaster/shared/domain';
import type { GameTimes } from '@poolmaster/shared/db';
import { readCacheTtlMs, type ReadCache } from '../../core/read-cache';
import { contestCutoff, cutoffFirstStart, cutoffLock } from './entry-window';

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
export interface ContestStatusCheck extends ContestStatusFacts, CheckTimes {
  contestId: string;
  status: ContestStatus;
  updatedAt: Date;
}

export type ContestStatusCache = ReadCache<ContestStatusFacts | null>;

/** The TTL from `CONTEST_STATUS_CACHE_TTL_MS`, in milliseconds, else 30 seconds; see `readCacheTtlMs`. */
export function readContestStatusCacheTtlMs(env: NodeJS.ProcessEnv): number {
  return readCacheTtlMs(env, 'CONTEST_STATUS_CACHE_TTL_MS');
}

/**
 * The facts of a contest as `findStatusSourceById` reads it. Its lock and first start are those of
 * the event it starts on (`startingSlotOf`), by the pick windows' own functions, as `ContestService.findContestTimes` answers
 * them. `gameTimes` holds a squares contest's own Game, and nothing for any other.
 */
export function contestStatusFactsOf(source: ContestStatusSource, gameTimes: readonly GameTimes[]): ContestStatusFacts {
  const cutoff = contestCutoff(source, source);
  const firstEventId = startingSlotOf(source)?.sportEventId ?? null;
  // The contest covers a slot of the event it starts on, so that event's own start is never an answer.
  const firstEvent = firstEventId === null ? undefined : { id: firstEventId, startDate: null };
  return {
    locksAt: firstEvent === undefined ? null : cutoffLock(cutoff, firstEvent, gameTimes),
    startsAt: firstEvent === undefined ? null : cutoffFirstStart(cutoff, source.coveredSlots, firstEvent, gameTimes),
    drawnAt: source.drawnAt ?? null,
  };
}

/** The check's answer at `now`: the contest's row as read for this request, with the kept facts. */
export function contestStatusCheckOf(contest: Pick<ContestRow, 'id' | 'status' | 'updatedAt'>, facts: ContestStatusFacts, now: Date): ContestStatusCheck {
  const { id: contestId, status, updatedAt } = contest;
  return { contestId, status, updatedAt, ...facts, answeredAt: now, checkAgainAt: contestCheckAgainAt({ status, locksAt: facts.locksAt }, now) };
}
