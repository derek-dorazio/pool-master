import type { LeagueMembershipRepository, SquadWithSeats, UserRepository } from '@poolmaster/shared/db';
import {
  hasActiveCommissioner,
  squadChangeRefusal,
  type LeagueMembershipStatus,
  type LeagueRole,
  type Squad,
  type SquadChangeRefusal,
  type SquadMembership,
  type User,
} from '@poolmaster/shared/domain';

/**
 * One owner of a squad: the active membership with the member's user and their role in the
 * squad's league (#1202), null only if they hold no membership there.
 */
export interface SquadMemberDetails {
  membership: SquadMembership;
  user: User;
  leagueRole: LeagueRole | null;
  /** The status of the owner's membership in the squad's league; null when they hold none. */
  leagueMembershipStatus: LeagueMembershipStatus | null;
}

/** A squad with its active owners (#1165): what a team page and the team list show. */
export interface SquadDetails extends Squad {
  members: SquadMemberDetails[];
  /** How many active owners the team has: its `members`. */
  memberCount: number;
  /** Whether an owner is an active commissioner of the league (`hasActiveCommissioner`, #4390). */
  hasCommissioner: boolean;
  /** Why the team takes no changes now, or null while it takes them (`squadChangeRefusal`, #4384). */
  changeRefusal: SquadChangeRefusal | null;
}

export interface SquadDetailsReads {
  users: Pick<UserRepository, 'findByIds'>;
  leagueMemberships: Pick<LeagueMembershipRepository, 'findByLeagueAndUsers'>;
}

/**
 * The league's squads with who sits in them and the role each holds in the league (#3997): the
 * accounts and the league memberships read once each, however many squads there are.
 */
export async function squadDetailsOf(leagueId: string, squads: readonly SquadWithSeats[], reads: SquadDetailsReads): Promise<SquadDetails[]> {
  const userIds = [...new Set(squads.flatMap((squad) => squad.seats.map((seat) => seat.userId)))];
  const [users, leagueMemberships] = await Promise.all([
    reads.users.findByIds(userIds),
    reads.leagueMemberships.findByLeagueAndUsers(leagueId, userIds),
  ]);
  const usersById = new Map(users.map((user) => [user.id, user]));
  const membershipByUser = new Map(leagueMemberships.map((membership) => [membership.userId, membership]));
  return squads.map(({ seats, ...squad }) => ({
    ...squad,
    hasCommissioner: hasActiveCommissioner(seats.map((seat) => membershipByUser.get(seat.userId))),
    changeRefusal: squadChangeRefusal(squad),
    memberCount: seats.length,
    members: seats.map((membership) => {
      const user = usersById.get(membership.userId);
      // A seat keeps its account: an account any seat names is not deleted.
      if (user === undefined) throw new Error(`Squad membership ${membership.id} names user ${membership.userId}, who is not there.`);
      const inLeague = membershipByUser.get(membership.userId);
      return { membership, user, leagueRole: inLeague?.role ?? null, leagueMembershipStatus: inLeague?.status ?? null };
    }),
  }));
}
