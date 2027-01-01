/**
 * Where an invitation stands (#2411), for league invitations and team-owner invitations alike. The
 * stored status says only whether it was accepted or revoked; a PENDING invitation past its
 * `expiresAt` has expired, and that is worked out here at read time, never stored. The list, the
 * preview and accepting all read it from here, and the web app shows what the API answers. What a
 * state allows (accepting, revoking, resending) is asked of the named questions below, so no
 * caller lists the states itself (#4279).
 */
import { assertNever, InvitationState, InviteType, type InvitationStatus, type SquadOwnerInvitationStatus } from '@poolmaster/contract';

/** How many days a new or resent invitation stays usable, for both kinds. */
export const INVITE_EXPIRY_DAYS = 7;
/** The most days a commissioner may keep a join link usable; a link made without a number never expires. */
export const INVITE_LINK_EXPIRY_DAYS_MAX = 90;

/** The most addresses a commissioner may invite in one send. */
export const INVITE_EMAILS_PER_SEND_MAX = 50;

/**
 * Why an invitation cannot be accepted. Never sent: each kind of invitation answers its own error
 * code for it, so it is not in the contract.
 */
export const InvitationRefusal = {
  ACCEPTED: 'ACCEPTED',
  REVOKED: 'REVOKED',
  EXPIRED: 'EXPIRED',
  EXHAUSTED: 'EXHAUSTED',
  EMAIL_MISMATCH: 'EMAIL_MISMATCH',
} as const;
export type InvitationRefusal = (typeof InvitationRefusal)[keyof typeof InvitationRefusal];

/** The stored statuses of both kinds of invitation. */
type StoredInvitationStatus = InvitationStatus | SquadOwnerInvitationStatus;

/** One invitation as the state reads it. */
export interface InvitationStateFacts {
  status: StoredInvitationStatus;
  /** An invitation sent to one person, or a link anyone may use. A team-owner invitation is always EMAIL. */
  inviteType: InviteType;
  /** When it stops being usable; null or undefined for a link that never expires. */
  expiresAt?: Date | null;
}

/** Whether a pending invitation with this expiry has run out at `now`: strictly past it. */
function isInvitationExpired(expiresAt: Date | null | undefined, now: Date): boolean {
  return expiresAt != null && now.getTime() > expiresAt.getTime();
}

/**
 * The invitation's state at `now`: its stored status, with a pending one past its expiry EXPIRED,
 * and a join link still usable ACTIVE.
 */
export function invitationStateOf(invitation: InvitationStateFacts, now: Date): InvitationState {
  switch (invitation.status) {
    case 'ACCEPTED':
      return InvitationState.ACCEPTED;
    case 'REVOKED':
      return InvitationState.REVOKED;
    case 'PENDING':
      if (isInvitationExpired(invitation.expiresAt, now)) return InvitationState.EXPIRED;
      return invitation.inviteType === InviteType.LINK ? InvitationState.ACTIVE : InvitationState.PENDING;
    default:
      return assertNever(invitation.status, 'invitation status');
  }
}

/** Whether an invitation in this state can still be accepted, so its link still works. */
export function canAcceptInvitation(state: InvitationState): boolean {
  switch (state) {
    case InvitationState.PENDING:
    case InvitationState.ACTIVE:
      return true;
    case InvitationState.ACCEPTED:
    case InvitationState.EXPIRED:
    case InvitationState.REVOKED:
      return false;
    default:
      return assertNever(state, 'invitation state');
  }
}

/** Whether an invitation in this state can be revoked: neither accepted nor revoked yet, past its expiry or not. */
export function canRevokeInvitation(state: InvitationState): boolean {
  return canAcceptInvitation(state) || state === InvitationState.EXPIRED;
}

/** Whether an invitation can be sent again: an emailed one neither accepted nor revoked yet. A join link has nobody to send it to. */
export function canResendInvitation(state: InvitationState, inviteType: InviteType): boolean {
  return inviteType === InviteType.EMAIL && canRevokeInvitation(state);
}
