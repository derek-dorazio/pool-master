import { displayString } from '@poolmaster/contract/display-strings';
import { ListSection, type DataGridColumns, type StatedRefusal } from '@/features/shared/ui';
import type { LeagueInvitationDto, SendLeagueInvitationsResponse } from '@/lib/api';
import { leagueInvitationsQueryOptions } from '../use-league-invitations-query';
import { inviteDetail, inviteLabel } from './invite-words';
import { InvitePeopleDialog } from './invite-people-dialog';
import { inviteRowActions } from './invites-row-actions';

/**
 * The invites still to be answered, and those whose link has run out. The list leaves out an
 * accepted or cancelled invite, so one that can no longer be accepted is an expired one.
 */
const INVITE_VIEWS = {
  label: displayString('page.teams.waitingInvitesInvitesToShow'),
  param: 'show',
  choices: [
    { label: displayString('page.teams.waitingInvitesPending'), testId: 'league-invites-pending', value: 'pending', empty: displayString('page.teams.waitingInvitesNoPendingInvites') },
    { label: displayString('page.teams.waitingInvitesExpired'), testId: 'league-invites-expired', value: 'expired', empty: displayString('page.teams.waitingInvitesNoExpiredInvites') },
  ],
  shows: (invitation: LeagueInvitationDto, view: string) => invitation.canAccept === (view === 'pending'),
} as const;

const COLUMNS: DataGridColumns<LeagueInvitationDto> = [
  {
    id: 'invited',
    header: displayString('page.teams.waitingInvitesInvited'),
    accessorFn: inviteLabel,
    enableColumnFilter: false,
    meta: { type: { kind: 'name', detail: inviteDetail } },
  },
  {
    id: 'status',
    header: displayString('page.teams.waitingInvitesStatus'),
    accessorFn: ({ status }) => status,
    enableColumnFilter: false,
    enableGlobalFilter: false,
    enableSorting: false,
    meta: { type: { kind: 'status', enumName: 'InvitationState' } },
  },
  {
    id: 'sentBy',
    header: displayString('page.teams.waitingInvitesSentBy'),
    accessorFn: ({ sentBy }) => sentBy?.name ?? displayString('page.teams.waitingInvitesAFormerMember'),
    enableColumnFilter: false,
    enableGlobalFilter: false,
    meta: { type: { kind: 'text', detail: ({ createdAt }) => ({ kind: 'date', value: createdAt }) } },
  },
  {
    id: 'expires',
    header: displayString('page.teams.waitingInvitesExpires'),
    accessorFn: ({ expiresAt }) => expiresAt ?? '',
    enableColumnFilter: false,
    enableGlobalFilter: false,
    meta: { type: { kind: 'date', direction: 'future', blank: displayString('page.teams.waitingInvitesNever') } },
  },
];

/** "Waiting on an answer": the invites not yet accepted or cancelled, with the one way to add to them. */
export function InvitesWaitingSection({ leagueId, onSent, refusal }: {
  leagueId: string;
  onSent: (answer: SendLeagueInvitationsResponse) => void;
  refusal: StatedRefusal | null;
}) {
  return (
    <ListSection<LeagueInvitationDto>
      columns={COLUMNS}
      create={{
        dialog: (close) => <InvitePeopleDialog leagueId={leagueId} onClose={close} onSent={onSent} />,
        label: displayString('page.teams.invitePeopleInvitePeople'),
        refusal,
      }}
      failed={displayString('page.teams.waitingInvitesWeCouldnT')}
      help={displayString('page.teams.waitingInvitesAcceptedInvitesLeave')}
      loading={displayString('page.teams.waitingInvitesLoadingInvites')}
      read={leagueInvitationsQueryOptions(leagueId)}
      rowActions={(invitation) => inviteRowActions(invitation, refusal)}
      rowName={inviteLabel}
      rowNoun="page.shared.gridRowInvite"
      search={displayString('page.teams.waitingInvitesFindAnEmail')}
      testId="league-waiting-invites"
      title={displayString('page.teams.waitingInvitesWaitingOnAn')}
      urlKey="invites"
      views={INVITE_VIEWS}
    />
  );
}
