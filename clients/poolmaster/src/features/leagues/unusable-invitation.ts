import { displayString } from '@poolmaster/shared/display-strings';
import { InvitationState } from '@poolmaster/shared/domain';
import type { InvitationPreviewResponse } from '@/lib/api';

// League and team-owner previews share this generated status union.
type InvitationPreviewStatus = InvitationPreviewResponse['invitation']['status'];

/** Why an invitation can't be used, as a status page's title and one line. */
export type UnusableInvitation = {
  body: string;
  kind: 'expired' | 'notFound';
  title: string;
};

/**
 * Why an invitation preview cannot be accepted, or null when it can. League invites and
 * team-owner invites share the lifecycle, so both join pages read their dead-link page from here
 * instead of offering a Join button the server will refuse. Keyed on every non-pending status, so
 * a new server status fails to compile here rather than silently showing Join.
 */
const UNUSABLE_INVITATIONS: Record<Exclude<InvitationPreviewStatus, typeof InvitationState.PENDING>, UnusableInvitation> = {
  EXPIRED: { kind: 'expired', get title() { return displayString('page.leagues.unusableExpiredTitle'); }, get body() { return displayString('page.leagues.unusableAskForNew'); } },
  REVOKED: { kind: 'expired', get title() { return displayString('page.leagues.unusableRevokedTitle'); }, get body() { return displayString('page.leagues.unusableAskForNew'); } },
  ACCEPTED: { kind: 'expired', get title() { return displayString('page.leagues.unusableAcceptedTitle'); }, get body() { return displayString('page.leagues.unusableAcceptedBody'); } },
};

/** An invite code the server doesn't know: mistyped, or cut short when it was copied. */
export const UNKNOWN_INVITATION: UnusableInvitation = {
  kind: 'notFound',
  get title() {
    return displayString('page.leagues.unusableUnknownTitle');
  },
  get body() {
    return displayString('page.leagues.unusableUnknownBody');
  },
};

export function describeUnusableInvitation(status: InvitationPreviewStatus | undefined): UnusableInvitation | null {
  if (!status || status === InvitationState.PENDING) {
    return null;
  }
  return UNUSABLE_INVITATIONS[status];
}
