import { useQuery } from '@tanstack/react-query';
import { listPlatformChampionshipYearsOptions, type ListPlatformChampionshipYearsResponse } from '@/lib/api';

/** The global championship years (#2666), newest first, each with what holds it open. */
export function usePlatformChampionshipYearsQuery() {
  return useQuery({
    ...listPlatformChampionshipYearsOptions(),
    select: (answer: ListPlatformChampionshipYearsResponse) => answer.championshipYears,
    retry: false,
  });
}
