import { queryOptions } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { getBracketLeaderboardOptions, getContestOptions, getContestStatusOptions } from '@/lib/api';
import { refusedByTheApi } from '@/test/refused-by-the-api';
import { asOfRead, timedRead, type CheckTimes } from './timed-read';

const REQUEST = { path: { contestId: 'contest-1' } };
/** Long past: a wait counted from the device's own clock would be over. */
const ANSWERED_AT = '2020-03-01T12:00:00.000Z';
const times = (checkAgainAt: string | null): CheckTimes => ({ answeredAt: ANSWERED_AT, checkAgainAt });

describe('timedRead', () => {
  const board = timedRead(getBracketLeaderboardOptions(REQUEST));
  /** A read of the times alone, to hold any answer. */
  const read = timedRead(queryOptions({ queryKey: ['timed'], queryFn: () => times(null) }));
  const waitOf = (data: CheckTimes | undefined) => read.refetchInterval({ state: { data } });

  it('waits as long as the API says, from its own clock', () => {
    expect(waitOf(times('2020-03-01T12:00:30.000Z'))).toBe(30_000);
  });

  it('sets no timer when the API wants no more checks, or before the first answer', () => {
    expect(waitOf(times(null))).toBe(false);
    expect(waitOf(undefined)).toBe(false);
  });

  it('caps a wait longer than a browser timer keeps, which would otherwise fire at once', () => {
    expect(waitOf(times('2020-06-01T12:00:00.000Z'))).toBe(2 ** 31 - 1);
  });

  it('asks again whenever the tab is looked at again', () => {
    expect(board.refetchOnWindowFocus).toBe('always');
  });

  it('asks again at once for a read that failed, three times over, and never for one the API refused', () => {
    expect([0, 1, 2, 3].map((failures) => board.retry(failures, refusedByTheApi('INTERNAL')))).toEqual([true, true, true, false]);
    expect(board.retry(0, new TypeError('Failed to fetch'))).toBe(true);
    expect(board.retry(0, refusedByTheApi('NO_ACCESS'))).toBe(false);
  });

  it('reads the times under the key an answer keeps them in', () => {
    const check = timedRead(queryOptions({ queryKey: ['checked'], queryFn: () => ({ contestStatus: times(null), contestId: 'contest-1' }) }), 'contestStatus');
    expect(check.refetchInterval({ state: { data: { contestStatus: times('2020-03-01T12:01:00.000Z'), contestId: 'contest-1' } } })).toBe(60_000);
    // The generated status check names its own key, and no other.
    expect(timedRead(getContestStatusOptions(REQUEST), 'contestStatus').refetchOnWindowFocus).toBe('always');
  });

  it('keeps the read\'s own key, and does not compile for an answer that carries no times', () => {
    expect(board.queryKey).toEqual(getBracketLeaderboardOptions(REQUEST).queryKey);
    // @ts-expect-error the contest read says neither when it answered nor when to ask again
    timedRead(getContestOptions(REQUEST));
  });
});

describe('asOfRead', () => {
  it('gives when the API answered and when this client got it, and null before the first answer', () => {
    expect(asOfRead({ data: times(null), dataUpdatedAt: 5 })).toEqual({ answeredAt: ANSWERED_AT, receivedAt: 5 });
    expect(asOfRead({ data: undefined, dataUpdatedAt: 0 })).toBeNull();
  });
});
