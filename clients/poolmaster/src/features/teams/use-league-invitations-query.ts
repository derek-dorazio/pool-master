import { queryOptions } from '@tanstack/react-query';
import { listLeagueInvitationsOptions, listLeagueInvitationsQueryKey } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';

/** A league's invitations read: what an invite, a resend or a revoke in the league makes stale. */
export function leagueInvitationReads(leagueId: string) {
  return [readsOf(listLeagueInvitationsQueryKey, { path: { id: leagueId } })];
}

/** A league's invitations still waiting on an answer, newest first, join links among them, for Commissioner tools › Invites. */
export function leagueInvitationsQueryOptions(leagueId: string) {
  return queryOptions({
    ...listLeagueInvitationsOptions({ path: { id: leagueId } }),
    enabled: Boolean(leagueId),
    retry: false,
    select: ({ invitations }) => invitations,
  });
}

/** The same read for the join link alone: the one the API names to share, or null while the league has none. */
export function joinLinkQueryOptions(leagueId: string) {
  return queryOptions({
    ...listLeagueInvitationsOptions({ path: { id: leagueId } }),
    enabled: Boolean(leagueId),
    retry: false,
    select: ({ invitations, joinLinkId }) => invitations.find(({ id }) => id === joinLinkId) ?? null,
  });
}

/** The same read for why no more invitation emails can be sent today, as the API states it, or null while they can. */
export function invitationSendRefusalQueryOptions(leagueId: string) {
  return queryOptions({
    ...listLeagueInvitationsOptions({ path: { id: leagueId } }),
    enabled: Boolean(leagueId),
    retry: false,
    select: ({ sendRefusal }) => sendRefusal,
  });
}
