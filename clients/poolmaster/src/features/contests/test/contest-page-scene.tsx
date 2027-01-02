import { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Route, Routes } from 'react-router';
import { LeaderboardKind, SlotKind } from '@poolmaster/contract';
import { AuthContext } from '@/features/auth/auth-context';
import { buildCurrentUser, buildLeagueSquad } from '@/features/leagues/test/fixtures';
import {
  getContestEntryStandingOptions,
  getContestEntryOptions,
  getLeagueOptions,
  listContestEntriesOptions,
  getLeagueSquadOptions,
  listEventRoundsOptions,
  type ContestDetailDto,
  type ContestEntryDetailDto,
  type ContestEntrySummaryDto,
  type ContestEntryStandingDetailDto,
  type ContestEntryStandingSummaryDto,
} from '@/lib/api';
import { bracketLeagueContextFixture } from './bracket-fixtures';
import { standingWith } from './entry-standing-fixtures';
import { eventRoundsResponse, roundSlot, TOURNAMENT_ROUND_SLOTS } from './round-slots';

const LEAGUE = bracketLeagueContextFixture();
const SESSION = { isAuthenticated: true, isLoading: false, isRootAdmin: false, user: buildCurrentUser(), clearSession: () => Promise.resolve() };

/** A tournament's rounds: all in its one slot, so named by number. */
const NUMBERED_ROUNDS = [1, 2, 3, 4].map(() => roundSlot(SlotKind.TOURNAMENT, 'The Masters'));

/** What the API answers the pieces of one contest's page, so a piece opens with nothing left to read. */
function answeredReads({ contest, entries, listed, ownEntry, picks }: { contest: ContestDetailDto; listed: readonly ContestEntrySummaryDto[] | null; ownEntry: ContestEntryDetailDto | null; entries: readonly ContestEntryStandingSummaryDto[]; picks: ContestEntryStandingDetailDto['picks'] | null }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const { league } = LEAGUE;
  // Only a lineup of teams has its rounds named, each for the stage it is.
  const namesStages = picks?.kind === LeaderboardKind.ROSTER && picks.picks.some(({ knockout }) => knockout !== null);
  client.setQueryData(getLeagueOptions({ path: { id: league.id } }).queryKey, LEAGUE);
  for (const { sportEventId } of contest.sportEvents) {
    client.setQueryData(listEventRoundsOptions({ path: { eventId: sportEventId } }).queryKey, eventRoundsResponse(sportEventId, namesStages ? TOURNAMENT_ROUND_SLOTS : NUMBERED_ROUNDS).data);
  }
  if (listed !== null) {
    client.setQueryData(listContestEntriesOptions({ path: { contestId: contest.id } }).queryKey, { entries: [...listed], enteredTeamCount: new Set(listed.map(({ squad }) => squad.id)).size, leagueTeamCount: 10 });
  }
  if (ownEntry !== null) {
    client.setQueryData(getContestEntryOptions({ path: { contestId: contest.id, entryId: ownEntry.id } }).queryKey, { contestId: contest.id, entry: ownEntry });
  }
  for (const { id: entryId, squad } of [...entries, ...(listed ?? [])]) {
    client.setQueryData(getLeagueSquadOptions({ path: { id: league.id, squadId: squad.id } }).queryKey, { squad: buildLeagueSquad({ ...squad, leagueId: league.id }) });
    if (picks === null) continue;
    for (const { contestSeasonSlotId } of contest.coveredSlots) {
      client.setQueryData(
        getContestEntryStandingOptions({ path: { contestId: contest.id, entryId }, query: { contestSeasonSlotId } }).queryKey,
        standingWith(picks, { id: entryId, contestSeasonSlotId, checkAgainAt: null }),
      );
    }
  }
  return client;
}

/** A contest page for a gallery story or a piece's test: a signed-in member of the league, at the contest's address, every read answered. */
export function ContestPageScene({ children, contest, entries = [], listed = null, ownEntry = null, picks = null }: {
  children: ReactNode;
  contest: ContestDetailDto;
  /** The entries whose team and picks a viewer can open. */
  entries?: readonly ContestEntryStandingSummaryDto[];
  /** Who has entered, as the entry list answers it before the lock. */
  listed?: readonly ContestEntrySummaryDto[] | null;
  /** One of the viewer's own entries whole, as opening its row before the lock reads it. */
  ownEntry?: ContestEntryDetailDto | null;
  /** What each of those entries picked, in whichever slot is shown. */
  picks?: ContestEntryStandingDetailDto['picks'] | null;
}) {
  const [client] = useState(() => answeredReads({ contest, entries, listed, ownEntry, picks }));
  return (
    <AuthContext.Provider value={SESSION}>
      <QueryClientProvider client={client}>
        <Routes location={`/league/${LEAGUE.league.leagueCode}/contests/${contest.id}`}>
          <Route element={children} path="/league/:leagueCode/contests/:contestId" />
        </Routes>
      </QueryClientProvider>
    </AuthContext.Provider>
  );
}
