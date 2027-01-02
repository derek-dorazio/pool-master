import { queryOptions } from '@tanstack/react-query';
import { listSquadOwnerInvitationsOptions, listSquadOwnerInvitationsQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** A league's co-owner invitations read: what an invite, a revoke or an accept in the league makes stale. */
export function teamOwnerInvitationReads(leagueId: string) {
  return [readsOf(listSquadOwnerInvitationsQueryKey, { path: { id: leagueId } })];
}

/** Every co-owner invitation in the league, whatever its status. One query, shared by the team pages. */
export function teamOwnerInvitationsQueryOptions(leagueId: string) {
  return queryOptions({
    ...readWhenKnown(listSquadOwnerInvitationsOptions, leagueId ? { path: { id: leagueId } } : null),
    select: (answer) => answer.invitations,
    retry: false,
  });
}
