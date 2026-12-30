import { EmailMessageStatus, EmailSkipReason, InvitationState } from '@poolmaster/contract';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import type { LeagueInvitationDto, SendLeagueInvitationsResponse } from '@/lib/api';
import type { ToastMessage } from '@/lib/toast-store';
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

/** A notice the Invites page keeps on screen after a send, for an address that needs more done. */
export type InviteNotice = { tone: 'info' | 'warning'; message: string };

/** What a send came to: the toast that confirms it, and a notice for each address that needs more. */
type InviteResults = { toast: ToastMessage; notices: InviteNotice[] };

/**
 * Every address in a pasted list (#2705): split on commas, semicolons and white space, blanks
 * dropped. Display input only: the API checks each address and how many may go at once.
 */
export function splitEmailList(text: string): string[] {
  return text.split(/[\s,;]+/).filter((email) => email.length > 0);
}

/**
 * What happened to the addresses the commissioner sent. One emailed invite is named in the toast
 * and several counted, and a send that emailed no one says so, with the notices for why; an invite made but not emailed, an address that already belongs to the
 * league and one already invited each keep a notice, so nothing silently reads as "sent".
 */
export function describeInviteResults(result: SendLeagueInvitationsResponse): InviteResults {
  const notices: InviteNotice[] = [];
  const emailed: string[] = [];
  for (const sent of result.sent) {
    const email = sent.email ?? '';
    // No email went out, so the commissioner has to share the link themselves: that stays on the page.
    if (sent.emailSkipReason === EmailSkipReason.SUPPRESSED) {
      notices.push({ tone: 'warning', message: displayString('page.teams.inviteSuppressed', { email }) });
    } else if (sent.emailStatus === EmailMessageStatus.SKIPPED) {
      notices.push({ tone: 'warning', message: displayString('page.teams.inviteNoEmail', { email }) });
    } else {
      emailed.push(email);
    }
  }
  for (const email of result.skippedMembers) {
    notices.push({ tone: 'info', message: displayString('page.teams.inviteAlreadyMember', { email }) });
  }
  for (const email of result.skippedDuplicates) {
    notices.push({ tone: 'info', message: displayString('page.teams.inviteAlreadyPending', { email }) });
  }
  const toast: ToastMessage = emailed.length === 0
    ? { title: displayString('page.teams.inviteNoneEmailed') }
    : {
      title: emailed.length === 1
        ? displayString('page.teams.inviteSent', { email: emailed[0] ?? '' })
        : displayString('page.teams.inviteSentCount', { count: emailed.length }),
      tone: 'success',
    };
  return { toast, notices };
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
