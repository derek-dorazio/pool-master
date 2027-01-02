import { queryOptions, useQuery } from '@tanstack/react-query';
import {
  getLeagueHomeContestsOptions,
  getLeagueHomeContestsQueryKey,
  listContestFinishedYearsOptions,
  listContestFinishedYearsQueryKey,
  listCurrentContestsOptions,
  listCurrentContestsQueryKey,
  listYearFinishedContestsOptions,
  listYearFinishedContestsQueryKey,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { timedRead } from '@/lib/timed-read';

/**
 * A league's contest list reads: its current contests, every finished year's and the finished
 * years. What a write that makes, changes, opens or deletes a contest in the league makes stale.
 */
export function leagueContestReads(leagueId: string) {
  return [
    readsOf(listCurrentContestsQueryKey, { path: { id: leagueId } }),
    readsOf(getLeagueHomeContestsQueryKey, { path: { id: leagueId } }),
    readsOf(listContestFinishedYearsQueryKey, { path: { id: leagueId } }),
    readsOf(listYearFinishedContestsQueryKey, { path: { id: leagueId } }),
  ];
}

/**
 * A league's current contests (#1161): in setup, open and live. One read and one cache entry for
 * every page, read again when the API says to, as a contest closes or starts. A finished contest is on `leagueFinishedContestsQueryOptions`, one year at a time.
 */
export function leagueContestsQueryOptions(leagueId: string) {
  return queryOptions({
    ...timedRead(listCurrentContestsOptions({ path: { id: leagueId } })),
    select: (answer) => answer.contests,
    enabled: Boolean(leagueId),
  });
}

/** The same read as `leagueContestsQueryOptions` for Manage contests' list, with whether the league has no contest at all, finished ones included. */
export function currentContestRowsQueryOptions(leagueId: string) {
  return queryOptions({
    ...timedRead(listCurrentContestsOptions({ path: { id: leagueId } })),
    select: ({ contests, noneInAnyView }) => ({ rows: contests, noneInAnyView }),
    enabled: Boolean(leagueId),
  });
}

/**
 * A league's current contests as League Home shows them (#4267): the ones it leads with and every
 * other, as the API splits them. Whole, because its countdowns count from when it was answered (`asOfRead`).
 */
export function useLeagueHomeContestsQuery(leagueId: string) {
  return useQuery({ ...timedRead(getLeagueHomeContestsOptions({ path: { id: leagueId } })), enabled: Boolean(leagueId) });
}

/**
 * Every contest that went final in one championship year, newest first, a closed year's as its
 * close saved them, without who won: Manage contests' History.
 */
export function leagueFinishedContestsQueryOptions(leagueId: string, year: number) {
  return queryOptions({
    ...listYearFinishedContestsOptions({ path: { id: leagueId }, query: { year } }),
    select: (answer) => answer.contests,
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/** The championship years a league has finished contests in, newest first (#1161). */
export function contestFinishedYearsQueryOptions(leagueId: string) {
  return queryOptions({
    ...listContestFinishedYearsOptions({ path: { id: leagueId } }),
    select: (answer) => answer.years,
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/** `contestFinishedYearsQueryOptions` for a page that does more than wait on it. */
export function useContestFinishedYearsQuery(leagueId: string) {
  return useQuery(contestFinishedYearsQueryOptions(leagueId));
}
