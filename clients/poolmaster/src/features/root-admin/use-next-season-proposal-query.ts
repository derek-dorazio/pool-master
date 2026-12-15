import { useQuery } from '@tanstack/react-query';
import { getNextSportLeagueSeasonProposalOptions } from '@/lib/api';

/** The values the form starts from (#1995): the API's proposal, read once per league. */
export function useNextSeasonProposalQuery(sportLeagueId: string) {
  return useQuery({
    ...getNextSportLeagueSeasonProposalOptions({ path: { sportLeagueId } }),
    retry: false,
  });
}
