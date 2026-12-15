import { useQuery } from '@tanstack/react-query';
import { getIngestionScheduleOptions } from '@/lib/api';

/**
 * The ingestion schedule as the API answers it (#2086): each sync kind's policy, whether it runs
 * and whether it has a switch, so the page never decides which sync is always on.
 */
export function useIngestionScheduleQuery() {
  return useQuery({ ...getIngestionScheduleOptions(), retry: false });
}
