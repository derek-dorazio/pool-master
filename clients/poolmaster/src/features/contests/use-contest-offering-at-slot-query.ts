import { skipToken, useQuery } from '@tanstack/react-query';
import { getContestOfferingAtSlot, type ContestOfferingAtSlotResponse } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';

/**
 * The league's contest already on a template's offering on one Season slot (#2693): one covering
 * exactly the offering's slots, as the API decides it. Start shows View for it, else Set up.
 */
export function useContestOfferingAtSlotQuery(input: { leagueId: string; templateId: string; seasonSlotId: string } | null) {
  return useQuery({
    queryKey: QueryKeys.contestOfferings.atSlot(input?.leagueId, input?.templateId, input?.seasonSlotId),
    queryFn: input === null ? skipToken : async (): Promise<ContestOfferingAtSlotResponse> => {
      const response = await getContestOfferingAtSlot({ path: { id: input.leagueId }, query: { templateId: input.templateId, seasonSlotId: input.seasonSlotId } });
      if (!response.data) {
        throwApiError(response.error, 'Contest offering at slot response is missing data.');
      }
      return response.data;
    },
    retry: false,
  });
}
