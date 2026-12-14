import { queryOptions, useQuery } from '@tanstack/react-query';
import { getLeagueSquad, type SquadDto } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';

/**
 * One team in a league, with its owners (#1165), as a query a component can read or prefetch.
 * A team that is not in the league fails with `SQUAD_NOT_FOUND`. Disabled until both ids are
 * known, so a viewer with no team issues no request.
 */
export function leagueSquadQueryOptions(leagueId: string, squadId: string | null) {
  return queryOptions({
    queryKey: QueryKeys.leagueTeams.detail(leagueId, squadId ?? ''),
    queryFn: async (): Promise<SquadDto> => {
      const response = await getLeagueSquad({ path: { id: leagueId, squadId: squadId ?? '' } });

      if (!response.data?.squad) {
        throwApiError(response.error, 'Team response is missing data.');
      }

      return response.data.squad;
    },
    enabled: Boolean(leagueId && squadId),
    retry: false,
  });
}

/** One team in a league, with its owners. A page about one team reads this rather than the whole team list. */
export function useLeagueSquadQuery(leagueId: string, squadId: string | null) {
  return useQuery(leagueSquadQueryOptions(leagueId, squadId));
}

/**
 * How long a peeked team stays fresh: a leaderboard is scanned for minutes, and a team's name
 * and owners rarely change in that time, so hovering a team's entries again reads nothing.
 */
const TEAM_PEEK_STALE_MS = 5 * 60_000;

/** A team as an entry's (i) peek reads it (#1564): the shared team read, kept fresh for minutes. */
export function teamPeekQueryOptions(leagueId: string, squadId: string) {
  return { ...leagueSquadQueryOptions(leagueId, squadId), staleTime: TEAM_PEEK_STALE_MS };
}

/** The team an entry's peek shows. */
export function useTeamPeekQuery(leagueId: string, squadId: string) {
  return useQuery(teamPeekQueryOptions(leagueId, squadId));
}
