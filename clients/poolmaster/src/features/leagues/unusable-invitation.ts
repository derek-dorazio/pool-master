import { displayString } from '@poolmaster/contract/display-strings';
import type { InvitationState } from '@poolmaster/contract';
import type { InvitationPreviewResponse } from '@/lib/api';

// League and team-owner previews share these generated fields.
type InvitationPreview = Pick<InvitationPreviewResponse['invitation'], 'canAccept' | 'status'>;

const USED_UP = () => ({ title: displayString('page.leagues.unusableAcceptedTitle'), body: displayString('page.leagues.unusableAcceptedBody') });

/** Keyed on every status, so a new one the API sends needs its own words. */
const ENDED_INVITATIONS: Record<InvitationState, () => { title: string; body: string }> = {
  EXPIRED: () => ({ title: displayString('page.leagues.unusableExpiredTitle'), body: displayString('page.leagues.unusableAskForNew') }),
  REVOKED: () => ({ title: displayString('page.leagues.unusableRevokedTitle'), body: displayString('page.leagues.unusableAskForNew') }),
  ACCEPTED: USED_UP,
  // The API answers these as usable. Were one not, it would have no use left.
  PENDING: USED_UP,
  ACTIVE: USED_UP,
};

/**
 * Why an invitation preview cannot be accepted, as the join page's `ended`, or null when it can.
 * League invites and team-owner invites share the lifecycle, so both join pages read their words
 * from here instead of offering a Join button the server will refuse. The API says whether it can
 * be accepted; the status only picks the words.
 */
export function endedInvitation({ canAccept, status }: InvitationPreview) {
  return canAccept ? null : { kind: 'expired' as const, ...ENDED_INVITATIONS[status]() };
}

/**
 * Where an invitation page leads when there is nothing to accept: the viewer's leagues, or sign in.
 * A code the server doesn't know was mistyped, or cut short when it was copied, and says so.
 */
export function invitationWayBack(isAuthenticated: boolean) {
  return {
    back: isAuthenticated
      ? { label: displayString('page.leagues.invitationStatusGoToMy'), to: '/welcome' }
      : { label: displayString('page.leagues.invitationStatusSignIn'), to: '/' },
    notFound: { title: displayString('page.leagues.unusableUnknownTitle'), body: displayString('page.leagues.unusableUnknownBody') },
  };
}
