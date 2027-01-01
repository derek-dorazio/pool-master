/**
 * The one invitation lifecycle (#2411) that league invitations (`InvitationService`) and team-owner
 * invitations (`SquadOwnerInvitationService`) both call: the code and expiry a new or resent
 * invitation gets. Whether one can be accepted is the domain's `acceptRefusalOf` and
 * `inviteEmailRefusal`; each service keeps only what accepting seats the person in, and maps a
 * refusal to its own error code.
 */
import { randomUUID } from 'node:crypto';
import { INVITE_EXPIRY_DAYS } from '@poolmaster/shared/domain';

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
