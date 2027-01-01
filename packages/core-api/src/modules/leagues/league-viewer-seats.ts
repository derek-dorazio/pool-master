import type { SquadMembershipRepository, SquadMembershipWithSquadName, UserRepository } from '@poolmaster/shared/db';
import { isActiveMembership, isActiveSquadMembership, type LeagueMembership, type User } from '@poolmaster/shared/domain';

/** The seats the viewer holds in a league now, each with the viewer it names; null where they hold none. */
export interface LeagueViewerSeats {
  league: { membership: LeagueMembership; user: User } | null;
  squad: { membership: SquadMembershipWithSquadName; user: User } | null;
}

export interface LeagueViewerSeatsReads {
  users: Pick<UserRepository, 'findById'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findByLeagueAndUserWithSquadName'>;
}

/**
 * The viewer's current seats in a league, from their membership as read, of any status. A seat that
 * has ended is null (#4383): a root admin may still read a league they left, and holds no seat there.
 */
export async function leagueViewerSeatsOf(
  leagueId: string,
  userId: string,
  membership: LeagueMembership | null,
  reads: LeagueViewerSeatsReads,
): Promise<LeagueViewerSeats> {
  const [squadMembership, user] = await Promise.all([
    reads.squadMemberships.findByLeagueAndUserWithSquadName(leagueId, userId),
    reads.users.findById(userId),
  ]);
  if (user === null) return { league: null, squad: null };
  return {
    league: isActiveMembership(membership) ? { membership, user } : null,
    squad: squadMembership !== null && isActiveSquadMembership(squadMembership) ? { membership: squadMembership, user } : null,
  };
}
