import { listLeagueMembersQueryKey } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';

/** A league's member roster read: what a join, a leave, a role change or an owner change in the league makes stale. */
export function leagueMemberReads(leagueId: string) {
  return [readsOf(listLeagueMembersQueryKey, { path: { id: leagueId } })];
}
