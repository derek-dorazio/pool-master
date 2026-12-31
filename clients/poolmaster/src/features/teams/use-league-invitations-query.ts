import { queryOptions, useQuery } from '@tanstack/react-query';
import { listLeagueInvitationsOptions, listLeagueInvitationsQueryKey } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';

/** A league's invitations read: what an invite, a resend or a revoke in the league makes stale. */
export function leagueInvitationReads(leagueId: string) {
  return [readsOf(listLeagueInvitationsQueryKey, { path: { id: leagueId } })];
}

/** A league's invitations still waiting on an answer, newest first, and the join link to share, for Commissioner tools › Invites. */
export function leagueInvitationsQueryOptions(leagueId: string) {
  return queryOptions({
    ...listLeagueInvitationsOptions({ path: { id: leagueId } }),
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/** `leagueInvitationsQueryOptions` for a section that does more than wait on it. */
export function useLeagueInvitationsQuery(leagueId: string) {
  return useQuery(leagueInvitationsQueryOptions(leagueId));
}
