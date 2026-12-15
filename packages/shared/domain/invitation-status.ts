/**
 * The declared moves of a league invitation's and a team-owner invitation's stored status
 * (#3160): a PENDING invitation is accepted or revoked, and neither comes back. Whether a pending
 * one has expired is `invitationStateOf`'s answer, never stored. Each moves only in its
 * repository adapter.
 */
import { InvitationStatus, SquadOwnerInvitationStatus } from '@poolmaster/contract';
import type { AnyStatusMove, StatusMove, StatusMoves } from './status-moves';

export const LEAGUE_INVITATION_STATUS_MOVES = {
  [InvitationStatus.PENDING]: [InvitationStatus.ACCEPTED, InvitationStatus.REVOKED],
  [InvitationStatus.ACCEPTED]: [],
  [InvitationStatus.REVOKED]: [],
} as const satisfies StatusMoves<InvitationStatus>;

/** The status a league invitation is created in. */
export const LEAGUE_INVITATION_INITIAL_STATUS = InvitationStatus.PENDING;

/** A declared move of a league invitation's status: into `To`, or any declared move. */
export type LeagueInvitationStatusMove<To extends InvitationStatus = InvitationStatus> = To extends InvitationStatus
  ? ([To] extends [AnyStatusMove<typeof LEAGUE_INVITATION_STATUS_MOVES>['to']] ? StatusMove<typeof LEAGUE_INVITATION_STATUS_MOVES, To> : never)
  : never;

/** The team-owner invitation's moves. The statuses one is created in are `SquadOwnerInvitationCreatedIn`. */
export const SQUAD_OWNER_INVITATION_STATUS_MOVES = {
  [SquadOwnerInvitationStatus.PENDING]: [SquadOwnerInvitationStatus.ACCEPTED, SquadOwnerInvitationStatus.REVOKED],
  [SquadOwnerInvitationStatus.ACCEPTED]: [],
  [SquadOwnerInvitationStatus.REVOKED]: [],
} as const satisfies StatusMoves<SquadOwnerInvitationStatus>;

/**
 * The statuses a team-owner invitation is created in: ACCEPTED when it is sent to someone who
 * already has an account, who is seated at once; PENDING otherwise. A create in any other status
 * does not compile.
 */
export type SquadOwnerInvitationCreatedIn = typeof SquadOwnerInvitationStatus.PENDING | typeof SquadOwnerInvitationStatus.ACCEPTED;

/** A declared move of a team-owner invitation's status: into `To`, or any declared move. */
export type SquadOwnerInvitationStatusMove<To extends SquadOwnerInvitationStatus = SquadOwnerInvitationStatus> = To extends SquadOwnerInvitationStatus
  ? ([To] extends [AnyStatusMove<typeof SQUAD_OWNER_INVITATION_STATUS_MOVES>['to']] ? StatusMove<typeof SQUAD_OWNER_INVITATION_STATUS_MOVES, To> : never)
  : never;
