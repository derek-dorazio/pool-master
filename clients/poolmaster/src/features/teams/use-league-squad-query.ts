import { queryOptions, useQuery } from '@tanstack/react-query';
import { getLeagueSquadOptions } from '@/lib/api';
import { readWhenKnown } from '@/lib/api-reads';

/**
 * One team in a league, with its owners (#1165). A page about one team reads this rather than
 * the whole team list. A team that is not in the league fails with `SQUAD_NOT_FOUND`. Waits
 * until both ids are known, so a viewer with no team issues no request.
 */
export function leagueSquadQueryOptions(leagueId: string, squadId: string | null) {
  return queryOptions({
    ...readWhenKnown(getLeagueSquadOptions, leagueId && squadId ? { path: { id: leagueId, squadId } } : null),
    select: (answer) => answer.squad,
    retry: false,
  });
}

/** `leagueSquadQueryOptions` for a page that does more than wait on it; a `Page` or a section takes the options. */
export function useLeagueSquadQuery(leagueId: string, squadId: string | null) {
  return useQuery(leagueSquadQueryOptions(leagueId, squadId));
}

/**
 * How long a peeked team stays fresh: a leaderboard is scanned for minutes, and a team's name
 * and owners rarely change in that time, so hovering a team's entries again reads nothing.
 */
const TEAM_PEEK_STALE_MS = 5 * 60_000;

/** A team as an entry's (i) peek reads or prefetches it (#1564): the shared team read, kept fresh for minutes. */
export function teamPeekQueryOptions(leagueId: string, squadId: string) {
  return { ...getLeagueSquadOptions({ path: { id: leagueId, squadId } }), staleTime: TEAM_PEEK_STALE_MS, retry: false };
}

/** The team an entry's peek shows. */
export function useTeamPeekQuery(leagueId: string, squadId: string) {
  return useQuery({ ...teamPeekQueryOptions(leagueId, squadId), select: (answer) => answer.squad });
}
