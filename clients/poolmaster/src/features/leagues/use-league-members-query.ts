import { useQuery } from '@tanstack/react-query';
import { listLeagueMembersOptions, listLeagueMembersQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** A league's member roster read: what a join, a leave, a role change or an owner change in the league makes stale. */
export function leagueMemberReads(leagueId: string) {
  return [readsOf(listLeagueMembersQueryKey, { path: { id: leagueId } })];
}

/**
 * A league's member roster (#202), for a page that lists the members. A squad owner's league role
 * comes on the squad read itself (#1202), and an invite names its own sender, so neither the team
 * pages nor Invites read this.
 *
 * This is NOT viewer context. `LeagueMembershipDto` here is every member's edge, and the
 * question it answers — "who is *this* person in the league?" — is a property of them, not of
 * the requester. The viewer's own standing comes from `useLeagueContext` (A8).
 */
export function useLeagueMembersQuery(leagueId: string) {
  const query = useQuery({
    ...readWhenKnown(listLeagueMembersOptions, leagueId ? { path: { id: leagueId } } : null),
    select: (answer) => answer.members,
    retry: false,
  });

  return { query, members: query.data };
}
