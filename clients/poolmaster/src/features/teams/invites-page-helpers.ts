import { EmailMessageStatus, EmailSkipReason, InvitationState } from '@poolmaster/shared/domain';
import { enumLabel, displayString } from '@poolmaster/shared/display-strings';
import type { LeagueInvitationDto, SendLeagueInvitationsResponse } from '@/lib/api';
import { buildInvitePath } from '@/features/leagues/league-routing';

export type InviteFilter = 'pending' | 'expired';

export function isInviteFilter(value: string): value is InviteFilter {
  return value === 'pending' || value === 'expired';
}

export type InviteRow = {
  invitation: LeagueInvitationDto;
  isEmail: boolean;
  isExpired: boolean;
  label: string;
  link: string;
  sentBy: string;
};

export function buildInviteUrl(inviteCode: string): string {
  return `${window.location.origin}${buildInvitePath(inviteCode)}`;
}

/** Whether the API answered this invitation as expired; the web never compares expiresAt with the clock. */
export function isExpiredInvitation(invitation: LeagueInvitationDto): boolean {
  return invitation.status === InvitationState.EXPIRED;
}

/** What an invite by email came to: a toast when it was sent, a notice when there is more to do. */
export type InviteOutcome = { kind: 'sent'; message: string } | { kind: 'notice'; tone: 'info' | 'warning'; message: string };

/**
 * What happened to the one email the commissioner sent. The server skips an address that already
 * belongs to the league or already has a pending invitation, and says so; without this the field
 * just cleared and read as "sent".
 */
export function describeInviteResult(result: SendLeagueInvitationsResponse): InviteOutcome | null {
  const sent = result.sent.at(0);
  if (sent) {
    // No email went out, so the commissioner has to share the link themselves: that stays on the page.
    if (sent.emailSkipReason === EmailSkipReason.SUPPRESSED) {
      return { kind: 'notice', tone: 'warning', message: displayString('page.teams.inviteSuppressed', { email: sent.email ?? '' }) };
    }
    return sent.emailStatus === EmailMessageStatus.SKIPPED
      ? { kind: 'notice', tone: 'warning', message: displayString('page.teams.inviteNoEmail', { email: sent.email ?? '' }) }
      : { kind: 'sent', message: displayString('page.teams.inviteSent', { email: sent.email ?? '' }) };
  }
  const [member] = result.skippedMembers;
  if (member) {
    return { kind: 'notice', tone: 'info', message: displayString('page.teams.inviteAlreadyMember', { email: member }) };
  }
  const [duplicate] = result.skippedDuplicates;
  if (duplicate) {
    return { kind: 'notice', tone: 'info', message: displayString('page.teams.inviteAlreadyPending', { email: duplicate }) };
  }
  return null;
}

const EMAIL_PROBLEM_STATUSES: ReadonlySet<EmailMessageStatus> = new Set([
  EmailMessageStatus.FAILED,
  EmailMessageStatus.BOUNCED,
  EmailMessageStatus.COMPLAINED,
]);

/**
 * An invite's email status. One not sent because the address is on the suppression list says
 * only that: the list is platform-wide, so the bounce or complaint may be another league's.
 */
export function emailStatusLabel(invitation: LeagueInvitationDto, status: EmailMessageStatus): string {
  return invitation.emailSkipReason === EmailSkipReason.SUPPRESSED ? displayString('page.teams.inviteSuppressedLabel') : enumLabel('EmailMessageStatus', status);
}

export function isEmailProblem(invitation: LeagueInvitationDto, status: EmailMessageStatus): boolean {
  return EMAIL_PROBLEM_STATUSES.has(status) || invitation.emailSkipReason === EmailSkipReason.SUPPRESSED;
}

export function joinedCount(count: number): string {
  return displayString('page.teams.joinedCount', { count });
}
