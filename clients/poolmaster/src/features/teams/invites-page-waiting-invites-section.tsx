import { displayString } from '@poolmaster/contract/display-strings';
import { InviteType } from '@poolmaster/contract';
import { useState } from 'react';
import type { LeagueInvitationDto, LeagueMembershipDto, ListLeagueInvitationsResponse } from '@/lib/api';
import {
  DateDisplay,
  ListSection,
  StatusBadge,
  Text,
  type DataGridColumns,
} from '@/features/shared/ui';
import { CancelInviteDialog } from './cancel-invite-dialog';
import {
  buildInviteUrl,
  emailStatusLabel,
  isEmailProblem,
  isExpiredInvitation,
  type InviteRow,
} from './invites-page-helpers';
import { inviteRowActions } from './invites-page-row-actions';
import { leagueInvitationsQueryOptions } from './use-league-invitations-query';

/** Which invites the list shows: those still to be answered, or those that ran out. */
const INVITE_VIEWS = {
  label: displayString('page.teams.waitingInvitesInvitesToShow'),
  param: 'show',
  choices: [
    { label: displayString('page.teams.waitingInvitesPending'), testId: 'league-invites-pending', value: 'pending', empty: displayString('page.teams.waitingInvitesNoPendingInvites') },
    { label: displayString('page.teams.waitingInvitesExpired'), testId: 'league-invites-expired', value: 'expired', empty: displayString('page.teams.waitingInvitesNoExpiredInvites') },
  ] as const,
  shows: (row: InviteRow, view: string) => row.isExpired === (view === 'expired'),
};

const COLUMNS: DataGridColumns<InviteRow> = [
  {
    id: 'invited',
    meta: { type: { kind: 'text' } },
    enableColumnFilter: false,
    header: displayString('page.teams.waitingInvitesInvited'),
    accessorFn: (row) => row.label,
    cell: ({ row }) => {
      const { invitation, isEmail, label } = row.original;
      return (
        <div className="min-w-0 space-y-1">
          <Text as="div" size="inherit" variant="strong">{label}</Text>
          {isEmail ? null : (
            <Text as="div" variant="caption">{displayString('page.teams.waitingJoined', { n: invitation.currentUses })}</Text>
          )}
          {invitation.emailStatus ? (
            <Text
              as="div"
              data-testid={`league-invitation-email-status-${invitation.id}`}
              size="xs"
              tone={isEmailProblem(invitation, invitation.emailStatus) ? 'danger' : 'muted'}
            >
              {emailStatusLabel(invitation, invitation.emailStatus)}
            </Text>
          ) : null}
        </div>
      );
    },
  },
  {
    id: 'status',
    enableColumnFilter: false,
    header: displayString('page.teams.waitingInvitesStatus'),
    enableSorting: false,
    enableGlobalFilter: false,
    cell: ({ row }) => (
      <StatusBadge data-testid={`league-invitation-status-${row.original.invitation.id}`} tone={row.original.isExpired ? 'neutral' : 'active'}>
        {row.original.isExpired
          ? displayString('page.teams.waitingInvitesExpired')
          : row.original.isEmail ? displayString('page.teams.waitingInvitesPending') : displayString('page.teams.waitingInvitesLinkActive')}
      </StatusBadge>
    ),
  },
  {
    id: 'sentBy',
    meta: { type: { kind: 'text' } },
    enableColumnFilter: false,
    header: displayString('page.teams.waitingInvitesSentBy'),
    enableGlobalFilter: false,
    accessorFn: (row) => row.sentBy,
    cell: ({ row }) => (
      <span className="whitespace-nowrap">
        {row.original.sentBy} ·{' '}
        <Text size="inherit" tone="muted">
          <DateDisplay timeStyle={null} tone="inherit" value={row.original.invitation.createdAt} />
        </Text>
      </span>
    ),
  },
  {
    id: 'expires',
    enableColumnFilter: false,
    header: displayString('page.teams.waitingInvitesExpires'),
    enableGlobalFilter: false,
    accessorFn: (row) => row.invitation.expiresAt ?? '',
    meta: { type: { kind: 'date', direction: 'future', blank: 'Never' } },
  },
];

/**
 * "Waiting on an answer": the invites not yet accepted or cancelled, searchable, each
 * with its status and a "⋯" of quick actions. An invite has no page of its own to open.
 */
export function InvitesPageWaitingInvitesSection({ isInactiveLeague, leagueId, membersByUserId }: {
  isInactiveLeague: boolean;
  leagueId: string;
  membersByUserId: Map<string, LeagueMembershipDto>;
}) {
  const [cancelling, setCancelling] = useState<InviteRow | null>(null);
  return (
    <>
      <ListSection<InviteRow>
        columns={COLUMNS}
        failed={displayString('page.teams.waitingInvitesWeCouldnT')}
        help={displayString('page.teams.waitingInvitesAcceptedInvitesLeave')}
        loading={displayString('page.teams.waitingInvitesLoadingInvites')}
        read={{
          ...leagueInvitationsQueryOptions(leagueId),
          select: ({ invitations }: ListLeagueInvitationsResponse) => invitations.map((invitation) => inviteRow(invitation, membersByUserId)),
        }}
        rowActions={(row) => inviteRowActions(row, { isInactiveLeague, leagueId, onCancel: setCancelling })}
        rowName={({ label }) => label}
        rowNoun="page.shared.gridRowInvite"
        search={displayString('page.teams.waitingInvitesFindAnEmail')}
        testId="league-waiting-invites"
        title={displayString('page.teams.waitingInvitesWaitingOnAn')}
        urlKey="invites"
        views={INVITE_VIEWS}
      />
      {cancelling ? <CancelInviteDialog leagueId={leagueId} onClose={() => setCancelling(null)} row={cancelling} /> : null}
    </>
  );
}

function inviteRow(invitation: LeagueInvitationDto, membersByUserId: Map<string, LeagueMembershipDto>): InviteRow {
  const isEmail = invitation.inviteType === InviteType.EMAIL;
  // The sender is null once their account is deleted, and missing from the members once they left.
  const inviter = invitation.invitedBy ? membersByUserId.get(invitation.invitedBy) : undefined;
  return {
    id: invitation.id,
    invitation,
    isEmail,
    isExpired: isExpiredInvitation(invitation),
    label: isEmail ? invitation.email ?? '' : displayString('page.teams.invitePeopleJoinLink'),
    link: buildInviteUrl(invitation.inviteCode),
    sentBy: inviter ? inviter.user.name : displayString('page.teams.waitingInvitesAFormerMember'),
  };
}
