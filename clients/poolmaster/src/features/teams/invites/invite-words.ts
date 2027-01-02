import { InviteType, assertNever } from '@poolmaster/contract';
import { displayString, enumLabel, enumLine } from '@poolmaster/contract/display-strings';
import type { DetailFact } from '@/features/shared/ui';
import type { LeagueInvitationDto } from '@/lib/api';

/** What an invite goes by: the address it was sent to, or that it is a join link. */
export function inviteLabel({ email }: LeagueInvitationDto): string {
  return email ?? displayString('page.teams.joinLink');
}

/** The line under an invite: where its email stands, or how many have joined with a link. */
export function inviteDetail({ currentUses, emailSkipReason, emailStatus, hasEmailProblem, inviteType }: LeagueInvitationDto): DetailFact | null {
  switch (inviteType) {
    case InviteType.LINK:
      return { kind: 'text', text: displayString('page.teams.waitingJoined', { n: currentUses }) };
    case InviteType.EMAIL:
      // The outbox keeps an email for 30 days, so an older invite has no more to say about it.
      if (emailStatus === null) return null;
      return { kind: 'text', isProblem: hasEmailProblem, text: emailSkipReason === null ? enumLabel('EmailMessageStatus', emailStatus) : enumLine('EmailSkipReason', emailSkipReason) };
    default:
      return assertNever(inviteType);
  }
}
