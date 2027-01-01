import type { dataTagSymbol } from '@tanstack/react-query';
import { isRefusal } from './errors';

/**
 * How a page follows an answer whose truth changes with time (#4403): the API says when it answered
 * (`answeredAt`) and when to ask again (`checkAgainAt`), and the read asks again then. The page
 * holds no interval and judges nothing from the clock.
 */

/** When an answer was made, and when to ask again, as the API sends them. */
export type CheckTimes = { answeredAt: string; checkAgainAt: string | null };

/** The keys of an answer that hold its times one level down: `contestStatus` of the status check. */
type TimedKey<TAnswer> = { [Key in keyof TAnswer]: TAnswer[Key] extends CheckTimes ? Key : never }[keyof TAnswer];

/** The generated options of a read, by the answer their key is tagged with. */
type ReadOptions<TAnswer> = { queryKey: { [dataTagSymbol]: TAnswer } };

/** What a query's own state holds of its last answer. */
type ReadState<TAnswer> = { state: { data?: TAnswer } };

/** What the time piece counts from: when the API answered, and when this client got the answer. */
export type AsOf = { answeredAt: string; receivedAt: number };

/** The longest wait a browser timer keeps: one set for longer fires at once. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

/**
 * How long until the API wants to be asked again: its `checkAgainAt`, counted from its own clock
 * (`answeredAt`), so a device whose clock is wrong still waits the right time. False when it wants
 * no more checks. A wait longer than a timer keeps ends early, and the next answer sets the rest.
 */
function nextCheckIn(check: CheckTimes | undefined): number | false {
  if (!check?.checkAgainAt) return false;
  return Math.min(Date.parse(check.checkAgainAt) - Date.parse(check.answeredAt), LONGEST_TIMER_MS);
}

/**
 * Whether to ask at once for a read that failed: a page follows its answers, and with none there is
 * no time to ask again at, so it would stay on its error. Not where the API refused.
 */
function isAskedAgainNow(failures: number, error: unknown): boolean {
  return failures < 3 && !isRefusal(error);
}

/**
 * The generated options of a read whose answer carries `answeredAt` and `checkAgainAt`, asked again
 * when the answer says to, whenever the tab is looked at again, and at once when it fails. An answer that keeps them under
 * a key of its own names it: `timedRead(getContestStatusOptions(request), 'contestStatus')`. An
 * answer without them does not compile.
 */
export function timedRead<TAnswer extends CheckTimes, TOptions extends object>(options: TOptions & ReadOptions<TAnswer>): TOptions & TimedOptions<TAnswer>;
export function timedRead<TAnswer, TOptions extends object>(options: TOptions & ReadOptions<TAnswer>, key: TimedKey<TAnswer>): TOptions & TimedOptions<TAnswer>;
export function timedRead(options: object, key?: string) {
  return {
    ...options,
    refetchInterval: ({ state: { data } }: ReadState<CheckTimes & Record<string, CheckTimes>>) => nextCheckIn(key === undefined ? data : data?.[key]),
    refetchOnWindowFocus: 'always',
    retry: isAskedAgainNow,
  };
}

type TimedOptions<TAnswer> = {
  refetchInterval: (read: ReadState<TAnswer>) => number | false;
  refetchOnWindowFocus: 'always';
  retry: (failures: number, error: unknown) => boolean;
};

/** A timed read's answer as `TimeUntil` counts from it: null until the read has answered. */
export function asOfRead(read: { data: CheckTimes | undefined; dataUpdatedAt: number }): AsOf | null {
  return read.data === undefined ? null : { answeredAt: read.data.answeredAt, receivedAt: read.dataUpdatedAt };
}
