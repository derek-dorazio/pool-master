/**
 * Where an invitation stands (#2411), for league invitations and team-owner invitations alike. The
 * stored status says only whether it was accepted or revoked; a PENDING invitation past its
 * `expiresAt` has expired, and that is worked out here at read time, never stored. The list, the
 * preview and accepting all read it from here, and the web app shows what the API answers.
 */
import { assertNever } from './assert-never';
import { InvitationState, type InvitationStatus, type SquadOwnerInvitationStatus } from './enums';

/** The stored statuses of both kinds of invitation. */
type StoredInvitationStatus = InvitationStatus | SquadOwnerInvitationStatus;

/** One invitation as the state reads it. */
export interface InvitationStateFacts {
  status: StoredInvitationStatus;
  /** When it stops being usable; null or undefined for a link that never expires. */
  expiresAt?: Date | null;
}

/** Whether a pending invitation with this expiry has run out at `now`: strictly past it. */
function isInvitationExpired(expiresAt: Date | null | undefined, now: Date): boolean {
  return expiresAt != null && now.getTime() > expiresAt.getTime();
}

/** The invitation's state at `now`: its stored status, with a pending one past its expiry EXPIRED. */
export function invitationStateOf(invitation: InvitationStateFacts, now: Date): InvitationState {
  switch (invitation.status) {
    case 'ACCEPTED':
      return InvitationState.ACCEPTED;
    case 'REVOKED':
      return InvitationState.REVOKED;
    case 'PENDING':
      return isInvitationExpired(invitation.expiresAt, now) ? InvitationState.EXPIRED : InvitationState.PENDING;
    default:
      return assertNever(invitation.status, 'invitation status');
  }
}
