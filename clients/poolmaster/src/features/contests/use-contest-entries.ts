import { queryOptions, useQuery } from '@tanstack/react-query';
import {
  getContestEntryOptions,
  getContestEntryQueryKey,
  listContestEntriesOptions,
  listContestEntriesQueryKey,
  listMyContestEntriesOptions,
  listMyContestEntriesQueryKey,
  type ContestDetailDto,
  type MyContestEntrySummaryDto,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { timedRead } from '@/lib/timed-read';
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
 * Who has entered one contest: each entry's name and team, for the contest page before its
 * leaderboard shows. Read when the page loads and again after one of the viewer's own entry
 * writes (`entryWriteReads`); never on a timer.
 */
export function contestEntriesQueryOptions(contestId: string) {
  return queryOptions({
    ...listContestEntriesOptions({ path: { contestId } }),
    enabled: Boolean(contestId),
    retry: false,
  });
}

/** Who has entered one contest, for a reader that is not a section's own `reads`. */
export function useContestEntriesQuery(contestId: string) {
  return useQuery(contestEntriesQueryOptions(contestId));
}

/**
 * What an entry write can change (#1197): the contest's entries, the contest's entry counts and
 * the viewer's entry ids on the contest read, and the viewer's entries across the contest's league.
 */
export function entryWriteReads(contest: Pick<ContestDetailDto, 'id' | 'leagueId'>) {
  return [...contestEntryReads(contest.id), ...contestReads(contest.id), ...myEntryReads(contest.leagueId)];
}

/**
 * What an entry write can change, for a write whose request names its contest and not its league:
 * the contest's entries, the contest read, and the viewer's entries in every league, since
 * neither the request nor the answer says which league. Only the list on screen reads again. Not
 * a pattern for a page that shows several leagues' entries at once: there the answer must name
 * the league. A write that does know its league uses `entryWriteReads`.
 */
export function contestEntryWriteReads(contestId: string) {
  return [...contestEntryReads(contestId), ...contestReads(contestId), readsOf(listMyContestEntriesQueryKey)];
}

/** One entry whole, with its picks as its viewer may see them. `enabled` false reads nothing: a list row that is not the viewer's own. */
export function contestEntryQueryOptions(contestId: string, entryId: string, enabled = true) {
  return queryOptions({
    ...getContestEntryOptions({ path: { contestId, entryId } }),
    enabled: enabled && Boolean(contestId && entryId),
    retry: false,
  });
}

/** One entry whole, for a reader that is not a page's frame. */
export function useContestEntryQuery(contestId: string, entryId: string, enabled = true) {
  return useQuery(contestEntryQueryOptions(contestId, entryId, enabled));
}

export type MyContestEntries = {
  /** The team's entries in the league's open and live contests, in the API's order: by contest, then entry number (#3317). */
  entries: readonly MyContestEntrySummaryDto[];
  isLoading: boolean;
  /** Whether the entries are known yet, as the rows that describe them read it. */
  state: MyEntriesState;
};

/**
 * The viewer's team's entries across the league's open and live contests, each with the slot
 * waiting for its picks, in one read however many there are (#1197, #3317). The server answers
 * for the viewer's own team, never another's. Read again when the API says to, as a slot locks or
 * starts.
 */
export function myContestEntriesQueryOptions(leagueId: string) {
  return queryOptions({
    ...timedRead(listMyContestEntriesOptions({ path: { id: leagueId } })),
    select: (answer) => answer.entries,
    enabled: Boolean(leagueId),
  });
}

/**
 * `myContestEntriesQueryOptions` for a page whose rows say they are still being read. `enabled`
 * only says whether to read, false for a viewer without a team, who has nothing to read.
 */
export function useMyContestEntries(leagueId: string, enabled: boolean): MyContestEntries {
  const query = useQuery({ ...myContestEntriesQueryOptions(leagueId), enabled: enabled && Boolean(leagueId) });
  return {
    entries: query.data ?? [],
    isLoading: query.isLoading,
    // A later read that fails keeps the entries already here.
    state: query.isLoadingError ? 'failed' : query.isLoading ? 'loading' : 'ready',
  };
}

/** The team's entries in one contest, in the API's order; none where the team has no entry in it. */
export function myContestEntriesOf(entries: readonly MyContestEntrySummaryDto[], contestId: string): MyContestEntrySummaryDto[] {
  return entries.filter((row) => row.contestId === contestId);
}
