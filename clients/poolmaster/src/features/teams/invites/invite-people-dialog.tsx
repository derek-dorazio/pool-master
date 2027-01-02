import { displayString } from '@poolmaster/contract/display-strings';
import { zSendLeagueInvitationsRequest } from '@poolmaster/contract/sdk/schemas';
import { FormDialog } from '@/features/shared/ui';
import type { SendLeagueInvitationsResponse } from '@/lib/api';
import { sendInvitesWrite } from './invitation-writes';

const inviteSchema = zSendLeagueInvitationsRequest.pick({ emails: true });

/** "Invite people": one address or a whole pasted list, each sent a link of its own. */
export function InvitePeopleDialog({ leagueId, onClose, onSent }: {
  leagueId: string;
  onClose: () => void;
  /** Given what the API answered, which names the addresses it skipped. */
  onSent: (answer: SendLeagueInvitationsResponse) => void;
}) {
  return (
    <FormDialog
      creates={displayString('page.teams.invitePeopleSendInvites')}
      fields={(field) => [
        field.emails('emails', { label: displayString('page.teams.invitePeopleEmails'), helperText: displayString('page.teams.invitePeoplePasteEmails') }),
      ]}
      onClose={onClose}
      open
      request={(body) => ({ path: { id: leagueId }, body })}
      schema={inviteSchema}
      testId="league-invite"
      then={onSent}
      title={displayString('page.teams.invitePeopleInvitePeople')}
      values={{ emails: [] }}
      write={sendInvitesWrite}
    />
  );
}
