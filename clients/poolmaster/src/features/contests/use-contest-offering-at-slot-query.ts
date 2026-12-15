import { useQuery } from '@tanstack/react-query';
import { getContestOfferingAtSlotOptions } from '@/lib/api';
import { readWhenKnown } from '@/lib/api-reads';

/**
 * The league's contest already on a template's offering on one Season slot (#2693): one covering
 * exactly the offering's slots, as the API decides it. Start shows View for it, else Set up.
 */
export function useContestOfferingAtSlotQuery(input: { leagueId: string; templateId: string; seasonSlotId: string } | null) {
  return useQuery({
    ...readWhenKnown(getContestOfferingAtSlotOptions, input === null ? null : {
      path: { id: input.leagueId },
      query: { templateId: input.templateId, seasonSlotId: input.seasonSlotId },
    }),
    retry: false,
  });
}
