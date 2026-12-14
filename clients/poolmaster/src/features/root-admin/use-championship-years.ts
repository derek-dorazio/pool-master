import { useQuery } from '@tanstack/react-query';
import { listPlatformChampionshipYears, type ChampionshipYearAdminDto } from '@/lib/api';
import { QueryKeys } from '@/lib/query-keys';

/** The global championship years (#2666), newest first, each with what holds it open. */
export function usePlatformChampionshipYearsQuery() {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.platformChampionshipYears,
    queryFn: async (): Promise<ChampionshipYearAdminDto[]> => {
      const response = await listPlatformChampionshipYears();
      return response.data.championshipYears;
    },
    retry: false,
  });
}
