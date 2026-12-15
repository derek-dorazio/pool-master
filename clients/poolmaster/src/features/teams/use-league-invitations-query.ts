import { useQuery } from '@tanstack/react-query';
import { listLeagueInvitationsOptions, listLeagueInvitationsQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** A league's invitations read: what an invite, a resend or a revoke in the league makes stale. */
export function leagueInvitationReads(leagueId: string) {
  return [readsOf(listLeagueInvitationsQueryKey, { path: { id: leagueId } })];
}

/** A league's invitations still waiting on an answer, newest first, and the join link to share, for Commissioner tools › Invites. No league reads nothing. */
export function useLeagueInvitationsQuery(leagueId: string) {
  return useQuery({
    ...readWhenKnown(listLeagueInvitationsOptions, leagueId ? { path: { id: leagueId } } : null),
    retry: false,
  });
}
