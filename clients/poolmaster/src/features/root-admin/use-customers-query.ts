import type { QueryKey } from '@tanstack/react-query';
import { listCustomerLeaguesQueryKey, listCustomerUsersQueryKey } from '@/lib/api';

/** Customers › Leagues: what any league's plan, gift or deletion makes stale. */
export function customerLeagueReads(): QueryKey[] {
  return [listCustomerLeaguesQueryKey()];
}

/** Customers › Users: what any user's edit or account action makes stale. */
export function customerUserReads(): QueryKey[] {
  return [listCustomerUsersQueryKey()];
}
