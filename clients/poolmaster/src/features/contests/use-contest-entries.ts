import { useQuery } from '@tanstack/react-query';
import type { ContestStatus } from '@poolmaster/shared/domain';
import {
  getContestEntryOptions,
  getContestEntryQueryKey,
  listContestEntriesOptions,
  listContestEntriesQueryKey,
  listMyContestEntriesOptions,
  listMyContestEntriesQueryKey,
  type ContestDto,
  type ContestEntryDto,
  type ContestEntryPlaceDto,
  type MyContestEntriesResponse,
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
  /** The best place among the viewer's entries in each live contest whose leaderboard ranks one, by contest id (#1565). */
  bestPlaceByContestId: ReadonlyMap<string, ContestEntryPlaceDto>;
  /** The viewer's team's entries in each of the league's open and live contests, by contest id. */
  entriesByContestId: ReadonlyMap<string, ContestEntryDto[]>;
  /** Each of the viewer's live entries' place, by entry id, for My team's Your entries (#1763). */
  placeByEntryId: ReadonlyMap<string, ContestEntryPlaceDto>;
  isError: boolean;
  isLoading: boolean;
  /** Whether the entries are known yet, as the rows that describe them read it. */
  state: MyEntriesState;
};

/**
 * The viewer's team's entries across the league's open and live contests, with each live entry's
 * place, in one read however many there are (#1197, #1565). The server answers for the viewer's
 * own team, never another's: `enabled` only says whether to read, false for a viewer without a
 * team, who has nothing to read.
 */
export function useMyContestEntries(leagueId: string, enabled: boolean): MyContestEntries {
  const query = useQuery({
    ...listMyContestEntriesOptions({ path: { id: leagueId } }),
    enabled: enabled && Boolean(leagueId),
    retry: false,
    // The web groups the answer by contest until the API answers by contest (#3317).
    select: groupByContest,
  });
  return {
    bestPlaceByContestId: query.data?.bestPlaceByContestId ?? NO_PLACES,
    entriesByContestId: query.data?.entriesByContestId ?? EMPTY,
    placeByEntryId: query.data?.placeByEntryId ?? NO_PLACES,
    isError: query.isError,
    isLoading: query.isLoading,
    state: query.isError ? 'failed' : query.isLoading ? 'loading' : 'ready',
  };
}

const EMPTY: ReadonlyMap<string, ContestEntryDto[]> = new Map();
const NO_PLACES: ReadonlyMap<string, ContestEntryPlaceDto> = new Map();

function groupByContest({ entries, places }: MyContestEntriesResponse) {
  const entriesByContestId = new Map<string, ContestEntryDto[]>();
  for (const entry of entries) {
    entriesByContestId.set(entry.contestId, [...(entriesByContestId.get(entry.contestId) ?? []), entry]);
  }
  const contestOf = new Map(entries.map((entry) => [entry.id, entry.contestId]));
  const bestPlaceByContestId = new Map<string, ContestEntryPlaceDto>();
  for (const place of places) {
    const contestId = contestOf.get(place.entryId);
    const best = contestId === undefined ? undefined : bestPlaceByContestId.get(contestId);
    if (contestId !== undefined && (best === undefined || place.position < best.position)) {
      bestPlaceByContestId.set(contestId, place);
    }
  }
  return { bestPlaceByContestId, entriesByContestId, placeByEntryId: new Map(places.map((place) => [place.entryId, place])) };
}
