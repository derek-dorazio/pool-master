/**
 * The declared moves of a league invitation's and a team-owner invitation's stored status
 * (#3160): a PENDING invitation is accepted or revoked, and neither comes back. Whether a pending
 * one has expired is `invitationStateOf`'s answer, never stored. Each moves only in its
 * repository adapter.
 */
import { InvitationStatus, SquadOwnerInvitationStatus } from './enums';
import type { StatusMoves } from './status-moves';

export const LEAGUE_INVITATION_STATUS_MOVES = {
  [InvitationStatus.PENDING]: [InvitationStatus.ACCEPTED, InvitationStatus.REVOKED],
  [InvitationStatus.ACCEPTED]: [],
  [InvitationStatus.REVOKED]: [],
} as const satisfies StatusMoves<InvitationStatus>;

/** The status a league invitation is created in. */
export const LEAGUE_INVITATION_INITIAL_STATUS = InvitationStatus.PENDING;

/**
 * The team-owner invitation's moves. One sent to someone who already has an account is created
 * ACCEPTED, as they are seated at once; any other is created PENDING.
 */
export const SQUAD_OWNER_INVITATION_STATUS_MOVES = {
  [SquadOwnerInvitationStatus.PENDING]: [SquadOwnerInvitationStatus.ACCEPTED, SquadOwnerInvitationStatus.REVOKED],
  [SquadOwnerInvitationStatus.ACCEPTED]: [],
  [SquadOwnerInvitationStatus.REVOKED]: [],
} as const satisfies StatusMoves<SquadOwnerInvitationStatus>;
