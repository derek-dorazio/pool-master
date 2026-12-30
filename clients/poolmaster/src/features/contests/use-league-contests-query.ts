import { useQuery } from '@tanstack/react-query';
import {
  listContestFinishedYearsOptions,
  listContestFinishedYearsQueryKey,
  listCurrentContestsOptions,
  listCurrentContestsQueryKey,
  listYearFinishedContestsOptions,
  listYearFinishedContestsQueryKey,
} from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/**
 * A league's contest list reads: its current contests, every finished year's and the finished
 * years. What a write that makes, changes, opens or deletes a contest in the league makes stale.
 */
export function leagueContestReads(leagueId: string) {
  return [
    readsOf(listCurrentContestsQueryKey, { path: { id: leagueId } }),
    readsOf(listContestFinishedYearsQueryKey, { path: { id: leagueId } }),
    readsOf(listYearFinishedContestsQueryKey, { path: { id: leagueId } }),
  ];
}

/**
 * The contest list reads of every league, for a write whose request names its contest alone:
 * deleting a contest and running its draw. It is wide because neither request nor its answer names
 * the league; only the league on screen reads again.
 */
export function leagueContestReadsOfEveryLeague() {
  return [readsOf(listCurrentContestsQueryKey), readsOf(listContestFinishedYearsQueryKey), readsOf(listYearFinishedContestsQueryKey)];
}

/**
 * A league's current contests (#1161): in setup, open and live. One query and one cache entry for
 * every page. A finished contest is on `useLeagueFinishedContestsQuery`, one year at a time.
 */
export function useLeagueContestsQuery(leagueId: string) {
  return useQuery({
    ...listCurrentContestsOptions({ path: { id: leagueId } }),
    select: (answer) => answer.contests,
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/**
 * Every contest that went final in one championship year, newest first, a closed year's as its
 * close saved them, without who won: Manage contests' History. Asks for nothing until a year is chosen.
 */
export function useLeagueFinishedContestsQuery(leagueId: string, year: number | null) {
  return useQuery({
    ...readWhenKnown(listYearFinishedContestsOptions, year === null ? null : { path: { id: leagueId }, query: { year } }),
    select: (answer) => answer.contests,
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/** The championship years a league has finished contests in, newest first (#1161). */
export function useContestFinishedYearsQuery(leagueId: string) {
  return useQuery({
    ...listContestFinishedYearsOptions({ path: { id: leagueId } }),
    select: (answer) => answer.years,
    enabled: Boolean(leagueId),
    retry: false,
  });
}
