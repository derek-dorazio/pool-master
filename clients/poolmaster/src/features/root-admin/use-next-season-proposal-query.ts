import { useQuery } from '@tanstack/react-query';
import { getNextSportLeagueSeasonProposal, type NextSportLeagueSeasonProposalResponse } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';

/** The values the form starts from (#1995): the API's proposal, read once per league. */
export function useNextSeasonProposalQuery(sportLeagueId: string) {
  return useQuery({
    queryKey: QueryKeys.sportLeagues.nextSeasonProposal(sportLeagueId),
    queryFn: async (): Promise<NextSportLeagueSeasonProposalResponse> => {
      const response = await getNextSportLeagueSeasonProposal({ path: { sportLeagueId } });
      if (!response.data) throwApiError(response.error, 'The next Season proposal response is missing data.');
      return response.data;
    },
    retry: false,
  });
}
