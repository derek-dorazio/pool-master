import { useRecentlyFinalContestsQuery } from '@/features/championships/use-championship-query';

/**
 * The league's contests that went final in the last few days (#1763), each with the viewer's
 * team's finish, for League Home's More contests: the API's own list (#3135), window, years and
 * order included, shown as it comes.
 */
export function useRecentlyFinalContests(leagueId: string, mySquadId: string | null) {
  return useRecentlyFinalContestsQuery(leagueId, mySquadId).data ?? [];
}
