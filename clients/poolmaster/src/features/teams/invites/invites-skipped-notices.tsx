import { displayString } from '@poolmaster/contract/display-strings';
import { Notice, formatAndList, useDisplayPreferences } from '@/features/shared/ui';
import type { SendLeagueInvitationsResponse } from '@/lib/api';

/** Who the last send did not invite, and why, so no address silently reads as sent: one notice a reason. */
export function InvitesSkippedNotices({ answer: { skippedDuplicates, skippedMembers } }: { answer: SendLeagueInvitationsResponse }) {
  const { locale } = useDisplayPreferences();
  return (
    <>
      {skippedMembers.length > 0 && (
        <Notice data-testid="league-invite-skipped-members">
          {displayString('page.teams.inviteAlreadyMember', { count: skippedMembers.length, emails: formatAndList(skippedMembers, locale) })}
        </Notice>
      )}
      {skippedDuplicates.length > 0 && (
        <Notice data-testid="league-invite-skipped-duplicates">
          {displayString('page.teams.inviteAlreadyPending', { count: skippedDuplicates.length, emails: formatAndList(skippedDuplicates, locale) })}
        </Notice>
      )}
    </>
  );
}
