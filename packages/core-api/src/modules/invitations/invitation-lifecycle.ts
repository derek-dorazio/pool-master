/**
 * The one invitation lifecycle (#2411) that league invitations (`InvitationService`) and team-owner
 * invitations (`SquadOwnerInvitationService`) both call: the code and expiry a new or resent
 * invitation gets, the invite email's "about" key, and the accept guard (status, expiry, uses and
 * the invited address). Each service keeps only what accepting seats the person in, and maps a
 * refusal to its own error code.
 */
import { randomUUID } from 'node:crypto';
import { assertNever, InvitationState, invitationStateOf, type InvitationStateFacts } from '@poolmaster/shared/domain';

/** How long a new or resent invitation stays usable. */
const INVITE_EXPIRY_DAYS = 7;

/** Why an invitation cannot be accepted. */
export const InvitationRefusal = {
  ACCEPTED: 'ACCEPTED',
  REVOKED: 'REVOKED',
  EXPIRED: 'EXPIRED',
  EXHAUSTED: 'EXHAUSTED',
  EMAIL_MISMATCH: 'EMAIL_MISMATCH',
} as const;
export type InvitationRefusal = (typeof InvitationRefusal)[keyof typeof InvitationRefusal];

/** An invitation as the accept guard reads it. Uses are absent on a kind that is single-use by design. */
export interface GuardedInvitation extends InvitationStateFacts {
  uses?: { max: number; current: number };
}

/** A fresh invite code and expiry: what a new invitation is written with, and what a resend renews. */
export function freshInviteTerms(now: Date): { inviteCode: string; expiresAt: Date } {
  return { inviteCode: newInviteCode(), expiresAt: daysAfter(now, INVITE_EXPIRY_DAYS) };
}

/** A short, URL-safe invite code. */
export function newInviteCode(): string {
  return randomUUID().replace(/-/g, '').slice(0, 12);
}

/** The date `days` days after `now`, for an expiry a commissioner chose. */
export function daysAfter(now: Date, days: number): Date {
  const date = new Date(now);
  date.setUTCDate(date.getUTCDate() + days);
  return date;
}

/**
 * The invite email's "about" key: a new code is a new email, so a resend is queued again while a
 * repeated request for the same code is not.
 */
export function inviteEmailAbout(invitation: { id: string; inviteCode: string }): string {
  return `${invitation.id}:${invitation.inviteCode}`;
}

/** An invited address as compared: trimmed and lower-cased. */
export function normalizeInviteEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Why the invitation cannot be accepted at `now`, or null when it can: accepted or revoked already,
 * past its expiry, or out of uses. The invited address is checked apart, by `inviteEmailRefusal`,
 * because the register-and-accept path has no account to compare yet.
 */
export function acceptRefusalOf(invitation: GuardedInvitation, now: Date): InvitationRefusal | null {
  const state = invitationStateOf(invitation, now);
  switch (state) {
    case InvitationState.ACCEPTED:
      return InvitationRefusal.ACCEPTED;
    case InvitationState.REVOKED:
      return InvitationRefusal.REVOKED;
    case InvitationState.EXPIRED:
      return InvitationRefusal.EXPIRED;
    case InvitationState.PENDING: {
      const uses = invitation.uses;
      return uses && uses.max > 0 && uses.current >= uses.max ? InvitationRefusal.EXHAUSTED : null;
    }
    default:
      return assertNever(state, 'invitation state');
  }
}

/**
 * EMAIL_MISMATCH when an invitation sent to one address is being accepted by an account with
 * another: a forwarded code must not let someone else in. Null when `invitedEmail` is null (a
 * shared link, which anyone may use) or the addresses match.
 */
export function inviteEmailRefusal(invitedEmail: string | null, acceptorEmail: string | undefined): InvitationRefusal | null {
  if (invitedEmail === null) return null;
  return normalizeInviteEmail(acceptorEmail ?? '') === normalizeInviteEmail(invitedEmail)
    ? null
    : InvitationRefusal.EMAIL_MISMATCH;
}
