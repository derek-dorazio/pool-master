import { useQuery } from '@tanstack/react-query';
import { getLeaguePlanUsageOptions } from '@/lib/api';

/**
 * What the league uses of its plan's caps now (#972): this year's sports leagues, and every
 * contest still taking entries with its entries, drafts included. Commissioners only.
 */
export function useLeaguePlanUsageQuery(leagueId: string) {
  return useQuery({
    ...getLeaguePlanUsageOptions({ path: { id: leagueId } }),
    retry: false,
  });
}
