import { displayString } from '@poolmaster/shared/display-strings';
import type { QueryKey } from '@tanstack/react-query';
import { useState, type SubmitEvent } from 'react';
import { generateInviteLink, sendLeagueInvitations, type LeagueInvitationDto } from '@/lib/api';
import {
  Button,
  CopyButton,
  FormField,
  Input,
  Notice,
  SectionCard,
  SectionStack,
  showToast,
  Text,
  Textarea,
} from '@/features/shared/ui';
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { buildInviteUrl, describeInviteResults, joinedCount, splitEmailList } from './invites-page-helpers';

type InvitesPageInvitePeopleSectionProps = {
  invitationsKey: QueryKey;
  isInactiveLeague: boolean;
  joinLink: LeagueInvitationDto | undefined;
  leagueId: string;
};

/**
 * Invite by email, a pasted list sent in one request (#2705), and the league's join link with Copy
 * and its invite code, which a commissioner can read out for the Join box on Welcome.
 */
export function InvitesPageInvitePeopleSection({ invitationsKey, isInactiveLeague, joinLink, leagueId }: InvitesPageInvitePeopleSectionProps) {
  const [inviteEmails, setInviteEmails] = useState('');
  const joinUrl = joinLink ? buildInviteUrl(joinLink.inviteCode) : '';

  const sendInviteMutation = useInvalidatingMutation({
    mutationFn: async (emails: string[]) => {
      const response = await sendLeagueInvitations({
        path: { id: leagueId },
        body: { emails },
      });
      if (!response.data) {
        throwApiError(response.error, 'Invitation send response is missing data.');
      }
      return response.data;
    },
    onSuccess: (result) => {
      const { toast } = describeInviteResults(result);
      if (toast) {
        showToast({ title: toast, tone: 'success' });
      }
    },
    invalidates: [invitationsKey, QueryKeys.leagueSetupGuide.byLeague(leagueId)],
  });

  const inviteLinkMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await generateInviteLink({ path: { id: leagueId }, body: {} });
      if (!response.data?.invitation) {
        throwApiError(response.error, 'Invite link generation did not return an invitation.');
      }
      return response.data.invitation;
    },
    invalidates: [invitationsKey, QueryKeys.leagueSetupGuide.byLeague(leagueId)],
  });

  async function handleSendInvite(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const emails = splitEmailList(inviteEmails);
    if (emails.length === 0 || isInactiveLeague) {
      return;
    }
    try {
      await sendInviteMutation.mutateAsync(emails);
      setInviteEmails('');
    } catch {
      // Error state is rendered from the mutation; the pasted list stays for a retry.
    }
  }

  const inviteNotices = sendInviteMutation.data ? describeInviteResults(sendInviteMutation.data).notices : [];

  return (
    <SectionCard testId="league-invite-people" title={displayString('page.teams.invitePeopleInvitePeople')}>
      <SectionStack>
        <form className="space-y-3 px-4 py-4" onSubmit={(event) => void handleSendInvite(event)}>
          <FormField helperText={displayString('page.teams.invitePeoplePasteEmails')} label={displayString('page.teams.invitePeopleInviteByEmail')}>
            <div className="flex flex-wrap items-start gap-3">
              <Textarea
                aria-label={displayString('page.teams.invitePeopleInviteByEmail')}
                className="min-w-0 flex-[1_1_16rem]"
                data-testid="league-invite-email"
                disabled={isInactiveLeague}
                onChange={(event) => setInviteEmails(event.target.value)}
                placeholder={displayString('page.teams.invitePeopleEmailListPlaceholder')}
                value={inviteEmails}
              />
              <Button
                data-testid="league-send-invite"
                disabled={sendInviteMutation.isPending || splitEmailList(inviteEmails).length === 0 || isInactiveLeague}
                type="submit"
              >
                {sendInviteMutation.isPending ? displayString('page.teams.invitePeopleSending') : displayString('page.teams.invitePeopleSendInvites')}
              </Button>
            </div>
          </FormField>
          {inviteNotices.map((notice) => (
            <Notice data-testid="league-invite-notice" key={notice.message} tone={notice.tone}>{notice.message}</Notice>
          ))}
          {sendInviteMutation.isError ? (
            <Notice data-testid="league-invite-error" tone="danger">
              {extractErrorMessage(sendInviteMutation.error, { fallback: displayString('page.teams.invitePeopleWeCouldNot') })}
            </Notice>
          ) : null}
        </form>

        <div className="space-y-3 px-4 py-4">
          <FormField
            helperText={joinLink
              ? displayString('page.teams.invitePeopleAnyoneJoined', { joined: joinedCount(joinLink.currentUses) })
              : displayString('page.teams.invitePeopleAnyoneWithThe')}
            label={displayString('page.teams.invitePeopleJoinLink')}
          >
            <div className="flex flex-wrap gap-3">
              <Input
                aria-label={displayString('page.teams.invitePeopleJoinLink')}
                className="min-w-0 flex-[1_1_16rem] font-mono"
                data-testid="league-join-url"
                placeholder={displayString('page.teams.invitePeopleNoJoinLink')}
                readOnly
                value={joinUrl}
              />
              <div className="flex gap-2">
                <CopyButton
                  disabled={!joinLink}
                  failedMessage={displayString('page.teams.invitePeopleCouldnTCopy')}
                  iconOnly
                  key={joinUrl}
                  label={displayString('page.teams.invitePeopleCopyJoinLink')}
                  testId="league-copy-join-url"
                  text={joinUrl}
                  variant="icon"
                />
                <Button
                  data-testid="league-create-join-url"
                  disabled={inviteLinkMutation.isPending || isInactiveLeague}
                  onClick={() => void inviteLinkMutation.mutateAsync().catch(() => undefined)}
                  type="button"
                  variant="secondary"
                >
                  {inviteLinkMutation.isPending ? displayString('page.teams.createTeamCreating') : joinLink ? displayString('page.teams.invitePeopleNewLink') : displayString('page.teams.invitePeopleCreateJoinLink')}
                </Button>
              </div>
            </div>
          </FormField>
          {joinLink ? (
            <Text as="p" data-testid="league-join-code" variant="meta">
              {displayString('page.teams.invitePeopleInviteCode', { code: joinLink.inviteCode })}
            </Text>
          ) : null}
          {inviteLinkMutation.isError ? (
            <Notice tone="danger">
              {extractErrorMessage(inviteLinkMutation.error, { fallback: displayString('page.teams.invitePeopleWeCouldNot2') })}
            </Notice>
          ) : null}
          {isInactiveLeague ? (
            <Text as="p" data-testid="league-invites-inactive" variant="meta">
              {displayString('page.teams.invitePeopleThisLeagueIs')}
            </Text>
          ) : null}
        </div>
      </SectionStack>
    </SectionCard>
  );
}
