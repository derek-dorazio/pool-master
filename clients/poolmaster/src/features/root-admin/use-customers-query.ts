import { useQuery, type QueryKey } from '@tanstack/react-query';
import {
  listCustomerLeaguesOptions,
  listCustomerLeaguesQueryKey,
  listCustomerUsersOptions,
  listCustomerUsersQueryKey,
  type ListCustomerLeaguesResponse,
  type ListCustomerUsersResponse,
} from '@/lib/api';

/** Customers › Leagues: what any league's plan, gift or deletion makes stale. */
export function customerLeagueReads(): QueryKey[] {
  return [listCustomerLeaguesQueryKey()];
}

/** Customers › Users: what any user's edit or account action makes stale. */
export function customerUserReads(): QueryKey[] {
  return [listCustomerUsersQueryKey()];
}

/** Every league on the platform (#1883), for Customers › Leagues; the grid filters it. */
export function useCustomerLeaguesQuery() {
  return useQuery({
    ...listCustomerLeaguesOptions(),
    select: (answer: ListCustomerLeaguesResponse) => answer.leagues,
    retry: false,
  });
}

/** Every user on the platform (#1883), for Customers › Users; the grid filters it. */
export function useCustomerUsersQuery() {
  return useQuery({
    ...listCustomerUsersOptions(),
    select: (answer: ListCustomerUsersResponse) => answer.users,
    retry: false,
  });
}
