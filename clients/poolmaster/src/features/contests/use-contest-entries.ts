import { useQuery } from '@tanstack/react-query';
import type { ContestStatus } from '@poolmaster/contract';
import {
  getContestEntryOptions,
  getContestEntryQueryKey,
  listContestEntriesOptions,
  listContestEntriesQueryKey,
  listMyContestEntriesOptions,
  listMyContestEntriesQueryKey,
  type ContestDto,
  type MyContestEntriesInContestDto,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { CONTEST_POLL_INTERVAL_MS, shouldPollContestEntries } from './contest-status';
import { contestReads } from './use-contest-query';
import type { MyEntriesState } from './my-contest-entry';

/** One contest's entry reads: its entry list and every one-entry read in it. */
export function contestEntryReads(contestId: string) {
  return [
    readsOf(listContestEntriesQueryKey, { path: { contestId } }),
    readsOf(getContestEntryQueryKey, { path: { contestId } }),
  ];
}

/** The viewer's entries across one league's current contests. */
function myEntryReads(leagueId: string) {
  return [readsOf(listMyContestEntriesQueryKey, { path: { id: leagueId } })];
}

/**
 * One contest's entries and whether its picks are revealed, polled while the contest is live so
 * the board follows play.
 */
export function useContestEntriesQuery(contestId: string, contestStatus: ContestStatus | undefined) {
  return useQuery({
    ...listContestEntriesOptions({ path: { contestId } }),
    enabled: Boolean(contestId),
    retry: false,
    refetchInterval: shouldPollContestEntries(contestStatus) ? CONTEST_POLL_INTERVAL_MS : false,
  });
}

/**
 * What an entry write can change (#1197): the contest's entries, the contest's entry counts and
 * the viewer's entry ids on the contest read, and the viewer's entries across the contest's league.
 */
export function entryWriteReads(contest: Pick<ContestDto, 'id' | 'leagueId'>) {
  return [...contestEntryReads(contest.id), ...contestReads(contest.id), ...myEntryReads(contest.leagueId)];
}

/** One entry with its picks, as its viewer may see them, and whether the contest's picks are revealed. */
export function useContestEntryQuery(contestId: string, entryId: string) {
  return useQuery({
    ...getContestEntryOptions({ path: { contestId, entryId } }),
    enabled: Boolean(contestId && entryId),
    retry: false,
  });
}

export type MyContestEntries = {
  /** The team's entries in each of the league's open and live contests it has entered, by contest, as the API answers them (#3317). */
  contests: readonly MyContestEntriesInContestDto[];
  isError: boolean;
  isLoading: boolean;
  /** Whether the entries are known yet, as the rows that describe them read it. */
  state: MyEntriesState;
};

/**
 * The viewer's team's entries across the league's open and live contests, by contest, with each
 * live entry's place and each contest's best place, in one read however many there are (#1197,
 * #1565, #3317). The server answers for the viewer's own team, never another's: `enabled` only
 * says whether to read, false for a viewer without a team, who has nothing to read.
 */
export function useMyContestEntries(leagueId: string, enabled: boolean): MyContestEntries {
  const query = useQuery({
    ...listMyContestEntriesOptions({ path: { id: leagueId } }),
    enabled: enabled && Boolean(leagueId),
    retry: false,
  });
  return {
    contests: query.data?.contests ?? [],
    isError: query.isError,
    isLoading: query.isLoading,
    state: query.isError ? 'failed' : query.isLoading ? 'loading' : 'ready',
  };
}

/** The API's row for one contest in the viewer's entries, or none where the team has no entry in it. */
export function myContestEntriesOf(contests: readonly MyContestEntriesInContestDto[], contestId: string): MyContestEntriesInContestDto | undefined {
  return contests.find((row) => row.contestId === contestId);
}
