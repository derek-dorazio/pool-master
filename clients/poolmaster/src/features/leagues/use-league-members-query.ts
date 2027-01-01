import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { listLeagueMembersOptions, listLeagueMembersQueryKey } from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';

/** A league's member roster read: what a join, a leave, a role change or an owner change in the league makes stale. */
export function leagueMemberReads(leagueId: string) {
  return [readsOf(listLeagueMembersQueryKey, { path: { id: leagueId } })];
}

/**
 * A league's member roster, indexed by user (#202): Invites names who sent each
 * invite from it, and League settings has its commissioners from its own read. A squad owner's league role comes on the squad read
 * itself (#1202), so the team pages no longer read this.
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

  const members = query.data;
  const membersByUserId = useMemo(
    () => new Map((members ?? []).map((member) => [member.userId, member])),
    [members],
  );

  return { query, members, membersByUserId };
}
