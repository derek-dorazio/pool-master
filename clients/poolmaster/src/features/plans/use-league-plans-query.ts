import { useQuery } from '@tanstack/react-query';
import { listLeaguePlansOptions } from '@/lib/api';

/**
 * Every plan's caps and features, lowest plan first (#945): the comparison table's columns. With
 * them, how long the Premium gift runs and each plan's contest expansion prices (#973).
 */
export function useLeaguePlansQuery() {
  return useQuery({
    ...listLeaguePlansOptions(),
    retry: false,
  });
}
