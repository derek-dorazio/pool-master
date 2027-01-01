/**
 * The declared moves of a league membership's and a squad membership's status (#3160). A member
 * leaves or is removed (ACTIVE to INACTIVE) and joins again (INACTIVE to ACTIVE); a membership is
 * created ACTIVE. Each moves only in its repository adapter, by one of these moves.
 */
import { LeagueMembershipStatus, LeagueRole, SquadMembershipStatus } from '@poolmaster/contract';
import type { AnyStatusMove, StatusMove, StatusMoves } from './status-moves';

export const LEAGUE_MEMBERSHIP_STATUS_MOVES = {
  [LeagueMembershipStatus.ACTIVE]: [LeagueMembershipStatus.INACTIVE],
  [LeagueMembershipStatus.INACTIVE]: [LeagueMembershipStatus.ACTIVE],
} as const satisfies StatusMoves<LeagueMembershipStatus>;

/** The status a league membership is created in. */
export const LEAGUE_MEMBERSHIP_INITIAL_STATUS = LeagueMembershipStatus.ACTIVE;

/** A declared move of a league membership's status: into `To`, or any declared move. */
export type LeagueMembershipStatusMove<To extends LeagueMembershipStatus = LeagueMembershipStatus> = To extends LeagueMembershipStatus
  ? ([To] extends [AnyStatusMove<typeof LEAGUE_MEMBERSHIP_STATUS_MOVES>['to']] ? StatusMove<typeof LEAGUE_MEMBERSHIP_STATUS_MOVES, To> : never)
  : never;

export const SQUAD_MEMBERSHIP_STATUS_MOVES = {
  [SquadMembershipStatus.ACTIVE]: [SquadMembershipStatus.INACTIVE],
  [SquadMembershipStatus.INACTIVE]: [SquadMembershipStatus.ACTIVE],
} as const satisfies StatusMoves<SquadMembershipStatus>;

/** The status a squad membership is created in. */
export const SQUAD_MEMBERSHIP_INITIAL_STATUS = SquadMembershipStatus.ACTIVE;

/** A declared move of a squad membership's status: into `To`, or any declared move. */
export type SquadMembershipStatusMove<To extends SquadMembershipStatus = SquadMembershipStatus> = To extends SquadMembershipStatus
  ? ([To] extends [AnyStatusMove<typeof SQUAD_MEMBERSHIP_STATUS_MOVES>['to']] ? StatusMove<typeof SQUAD_MEMBERSHIP_STATUS_MOVES, To> : never)
  : never;

/**
 * Whether a league membership is a current seat (#4005): the one answer to "is this person a member
 * of the league now", for every access check, notice and count that asks it. False for no
 * membership, so a read that may find none is answered whole; true narrows it to the found seat.
 * Don't use for: whether the member manages the league (`isActiveCommissioner`), or a squad seat
 * (`isActiveSquadMembership`).
 */
export function isActiveMembership<T extends { status: LeagueMembershipStatus }>(
  membership: T | null | undefined,
): membership is T & { status: typeof LeagueMembershipStatus.ACTIVE } {
  return membership?.status === LeagueMembershipStatus.ACTIVE;
}

/**
 * Whether the membership is an active commissioner's (#2962): the person's own seat, with no
 * root-admin bypass. It answers what is a commissioner's own rather than what they may do: the
 * setup guide (#2705), the league selector's Commissioner label and `hasActiveCommissioner`.
 * Don't use for: whether the viewer manages the league, where a root admin does too (`managesLeague`).
 */
export function isActiveCommissioner(
  membership: { status: LeagueMembershipStatus; role: LeagueRole } | null | undefined,
): boolean {
  return isActiveMembership(membership) && membership.role === LeagueRole.COMMISSIONER;
}

/**
 * Whether one of a team's owners is an active commissioner of its league (#4390), from the owners'
 * seats in the league. An owner who holds no seat there is null and counts for nothing.
 */
export function hasActiveCommissioner(
  ownersInLeague: ReadonlyArray<{ status: LeagueMembershipStatus; role: LeagueRole } | null | undefined>,
): boolean {
  return ownersInLeague.some(isActiveCommissioner);
}

/**
 * Whether a squad membership is a current seat on its squad (#4005): the one answer to "does this
 * person own or co-own the team now", for every access check, owner change and member count. False
 * for no seat, so a read that may find none is answered whole; true narrows it to the found seat.
 * Don't use for: the person's seat in the league (`isActiveMembership`).
 */
export function isActiveSquadMembership<T extends { status: SquadMembershipStatus }>(
  seat: T | null | undefined,
): seat is T & { status: typeof SquadMembershipStatus.ACTIVE } {
  return seat?.status === SquadMembershipStatus.ACTIVE;
}
