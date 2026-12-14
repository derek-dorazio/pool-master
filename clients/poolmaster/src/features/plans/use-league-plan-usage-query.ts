import { useQuery } from '@tanstack/react-query';
import { getLeaguePlanUsage, type LeaguePlanUsageResponse } from '@/lib/api';
import { QueryKeys } from '@/lib/query-keys';

/**
 * What the league uses of its plan's caps now (#972): this year's sports leagues, and every
 * contest still taking entries with its entries, drafts included. Commissioners only.
 */
export function useLeaguePlanUsageQuery(leagueId: string) {
  return useQuery({
    queryKey: QueryKeys.plans.usage(leagueId),
    queryFn: async (): Promise<LeaguePlanUsageResponse> => {
      const response = await getLeaguePlanUsage({ path: { id: leagueId } });
      return response.data;
    },
    retry: false,
  });
}
