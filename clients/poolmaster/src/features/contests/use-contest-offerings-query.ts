import { skipToken, useQuery } from '@tanstack/react-query';
import { listContestOfferings, type ContestOfferingListResponse } from '@/lib/api';
import { QueryKeys } from '@/lib/query-keys';

/**
 * The league's offerings (#2020): each template with the Season slots a contest of it would cover,
 * its label, suggested name, dates, teams and whether it opens now, and each of their events' next
 * slot. The API works them out; Create contest offers them as they come.
 */
export function useContestOfferingsQuery(leagueId: string | undefined) {
  return useQuery({
    queryKey: QueryKeys.contestOfferings.byLeague(leagueId),
    queryFn: leagueId === undefined ? skipToken : async (): Promise<ContestOfferingListResponse> => {
      const response = await listContestOfferings({ path: { id: leagueId } });
      return response.data;
    },
    retry: false,
  });
}
