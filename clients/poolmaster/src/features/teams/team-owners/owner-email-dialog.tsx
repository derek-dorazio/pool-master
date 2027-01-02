import { displayString } from '@poolmaster/contract/display-strings';
import { zCreateSquadOwnerInvitationRequest, zReplaceSquadOwnerRequest } from '@poolmaster/contract/sdk/schemas';
import { FormDialog, type StatedRefusal } from '@/features/shared/ui';
import { inviteOwnerWrite, replaceOwnerWrite } from './owner-writes';

type TeamAt = { leagueId: string; squadId: string; teamName: string; refusal: StatedRefusal | null; onClose: () => void };

/** "Invite an owner": one email address, which is sent a link to accept. */
export function InviteOwnerDialog({ leagueId, onClose, refusal, squadId, teamName }: TeamAt) {
  return (
    <FormDialog
      creates={displayString('page.teams.ownersInvite')}
      description={displayString('page.teams.ownersAddIntro', { team: teamName })}
      fields={(field) => [field.text('email', { as: 'email', label: displayString('page.teams.ownersCoOwnerEmail') })]}
      onClose={onClose}
      open
      refusal={refusal}
      request={(body) => ({ path: { id: leagueId, squadId }, body })}
      schema={zCreateSquadOwnerInvitationRequest}
      testId="team-owner-invite"
      title={displayString('page.teams.ownersInviteAnOwner')}
      values={{ email: '' }}
      write={inviteOwnerWrite}
    />
  );
}

/** "Replace {name}": the email that takes the owner's place. Asks before it sends. */
export function ReplaceOwnerDialog({ leagueId, onClose, ownerName, refusal, squadId, teamName, userId }: TeamAt & { ownerName: string; userId: string }) {
  return (
    <FormDialog
      creates={displayString('page.teams.ownersReplace')}
      description={displayString('page.teams.ownersReplaceIntro', { team: teamName })}
      fields={(field) => [field.text('email', { as: 'email', label: displayString('page.teams.ownersReplacementOwnerEmail') })]}
      onClose={onClose}
      open
      refusal={refusal}
      request={(body) => ({ path: { id: leagueId, squadId, userId }, body })}
      schema={zReplaceSquadOwnerRequest}
      testId="team-owner-replace"
      title={displayString('page.teams.ownersReplaceNamed', { owner: ownerName })}
      values={{ email: '' }}
      write={replaceOwnerWrite}
    />
  );
}
