/**
 * The declared moves of a league membership's and a squad membership's status (#3160). A member
 * leaves or is removed (ACTIVE to INACTIVE) and joins again (INACTIVE to ACTIVE); a membership is
 * created ACTIVE. Each moves only in its repository adapter, by one of these moves.
 */
import { LeagueMembershipStatus, SquadMembershipStatus } from '@poolmaster/contract';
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
