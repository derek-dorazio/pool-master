import { queryOptions } from '@tanstack/react-query';
import { listSquadOwnerInvitationsOptions, listSquadOwnerInvitationsQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** A league's co-owner invitations read: what an invite, a revoke or an accept in the league makes stale. */
export function teamOwnerInvitationReads(leagueId: string) {
  return [readsOf(listSquadOwnerInvitationsQueryKey, { path: { id: leagueId } })];
}

/** The one read both questions below ask: it waits until the league is known. */
function ownerInvitationsRead(leagueId: string) {
  return readWhenKnown(listSquadOwnerInvitationsOptions, leagueId ? { path: { id: leagueId } } : null);
}

/** Every co-owner invitation in the league, whatever its status. One query, shared by the team pages. */
export function teamOwnerInvitationsQueryOptions(leagueId: string) {
  return queryOptions({
    ...ownerInvitationsRead(leagueId),
    select: (answer) => answer.invitations,
    retry: false,
  });
}

/** The same read for why no more invitation emails can be sent today, as the API states it, or null while they can. */
export function ownerInvitationSendRefusalQueryOptions(leagueId: string) {
  return queryOptions({
    ...ownerInvitationsRead(leagueId),
    select: ({ sendRefusal }) => sendRefusal,
    retry: false,
  });
}
