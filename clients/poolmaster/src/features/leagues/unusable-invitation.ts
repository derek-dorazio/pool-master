import { displayString } from '@poolmaster/contract/display-strings';
import type { InvitationState } from '@poolmaster/contract';
import type { InvitationPreviewResponse } from '@/lib/api';

// League and team-owner previews share these generated fields.
type InvitationPreview = Pick<InvitationPreviewResponse['invitation'], 'canAccept' | 'status'>;

/** Why an invitation can't be used, as a status page's title and one line. */
export type UnusableInvitation = {
  body: string;
  kind: 'expired' | 'notFound';
  title: string;
};

const USED_UP: UnusableInvitation = { kind: 'expired', get title() { return displayString('page.leagues.unusableAcceptedTitle'); }, get body() { return displayString('page.leagues.unusableAcceptedBody'); } };

/**
 * Why an invitation preview cannot be accepted, or null when it can. League invites and
 * team-owner invites share the lifecycle, so both join pages read their dead-link page from here
 * instead of offering a Join button the server will refuse. The API says whether it can be accepted;
 * the status only picks the words, and is keyed on every value so a new one needs its own.
 */
const UNUSABLE_INVITATIONS: Record<InvitationState, UnusableInvitation> = {
  EXPIRED: { kind: 'expired', get title() { return displayString('page.leagues.unusableExpiredTitle'); }, get body() { return displayString('page.leagues.unusableAskForNew'); } },
  REVOKED: { kind: 'expired', get title() { return displayString('page.leagues.unusableRevokedTitle'); }, get body() { return displayString('page.leagues.unusableAskForNew'); } },
  ACCEPTED: USED_UP,
  // The API answers these as usable. Were one not, it would have no use left.
  PENDING: USED_UP,
  ACTIVE: USED_UP,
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

export function describeUnusableInvitation(invitation: InvitationPreview | undefined): UnusableInvitation | null {
  if (!invitation || invitation.canAccept) {
    return null;
  }
  return UNUSABLE_INVITATIONS[invitation.status];
}
