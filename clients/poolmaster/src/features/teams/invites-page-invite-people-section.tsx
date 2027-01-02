import { displayString } from '@poolmaster/contract/display-strings';
import { useState, type SubmitEvent } from 'react';
import { generateInviteLinkMutation, sendLeagueInvitationsMutation, type LeagueInvitationDto } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import {
  Button,
  CopyButton,
  FormField,
  Input,
  Notice,
  SectionCard,
  SectionStack,
  Text,
  Textarea,
  type StatedRefusal,
} from '@/features/shared/ui';
import { errorAnswerOf, extractErrorMessage } from '@/lib/errors';
import { errorDetailsOf } from '@poolmaster/contract/error-details';
import { buildInviteUrl, describeInviteResults, joinedCount, splitEmailList, type InviteNotice } from './invites-page-helpers';
import { leagueInvitationReads } from './use-league-invitations-query';
import { teamOwnerInvitationReads } from './use-team-owner-invitations-query';
import { setupGuideReads } from '@/features/leagues/components';

const sendInvitesWrite = apiWrite(sendLeagueInvitationsMutation, {
  // Every invitation counts towards the one limit both lists state.
  invalidates: (_answer, request) => [...leagueInvitationReads(request.path.id), ...teamOwnerInvitationReads(request.path.id), ...setupGuideReads(request.path.id)],
  saved: (answer) => describeInviteResults(answer).toast,
  log: { feature: 'invites-page-invite-people-section', action: 'leagueInvitations.send' },
});

const createJoinLinkWrite = apiWrite(generateInviteLinkMutation, {
  invalidates: (_answer, request) => [...leagueInvitationReads(request.path.id), ...setupGuideReads(request.path.id)],
  saved: () => ({ title: displayString('page.teams.invitePeopleJoinLinkCreated'), tone: 'success' }),
  log: { feature: 'invites-page-invite-people-section', action: 'leagueInvitations.joinLink.create' },
});

/** A refused send in words; one past the day's limit says how many more the league can still send (#4628). */
function sendErrorWords(error: unknown): string {
  const overLimit = errorDetailsOf('LEAGUE_INVITATION_DAILY_LIMIT_REACHED', errorAnswerOf(error));
  return overLimit
    ? displayString('page.teams.invitePeopleOverDailyLimit', { left: overLimit.leftToday })
    : extractErrorMessage(error, { fallback: displayString('page.teams.invitePeopleWeCouldNot') });
}

type InvitesPageInvitePeopleSectionProps = {
  isInactiveLeague: boolean;
  joinLink: LeagueInvitationDto | undefined;
  leagueId: string;
  /** Why no more invitation emails can be sent today, as the API answered it. */
  sendRefusal: StatedRefusal | null;
};

/**
 * Invite by email, a pasted list sent in one request (#2705), and the league's join link with Copy
 * and its invite code, which a commissioner can read out for the Join box on Welcome.
 */
export function InvitesPageInvitePeopleSection({ isInactiveLeague, joinLink, leagueId, sendRefusal }: InvitesPageInvitePeopleSectionProps) {
  const [inviteEmails, setInviteEmails] = useState('');
  const joinUrl = joinLink ? buildInviteUrl(joinLink.inviteCode) : '';

  // What the last send leaves to do by hand, such as an address no email went out to.
  const [inviteNotices, setInviteNotices] = useState<InviteNotice[]>([]);
  const sendInvites = useWrite(sendInvitesWrite);
  const createJoinLink = useWrite(createJoinLinkWrite);

  async function handleSendInvite(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const emails = splitEmailList(inviteEmails);
    if (emails.length === 0 || isInactiveLeague || sendRefusal !== null) {
      return;
    }
    setInviteNotices([]);
    // A refusal keeps the pasted list for another try.
    const outcome = await sendInvites.run({ path: { id: leagueId }, body: { emails } });
    if (outcome.saved) {
      setInviteEmails('');
      setInviteNotices(describeInviteResults(outcome.answer).notices);
    }
  }

  return (
    <SectionCard testId="league-invite-people" title={displayString('page.teams.invitePeopleInvitePeople')}>
      <SectionStack>
        <form className="space-y-3 px-4 py-4" onSubmit={(event) => void handleSendInvite(event)}>
          <FormField helperText={displayString('page.teams.invitePeoplePasteEmails')} label={displayString('page.teams.invitePeopleInviteByEmail')}>
            <div className="flex flex-wrap items-start gap-3">
              <div className="flex min-w-0 flex-[1_1_16rem]">
                <Textarea
                  aria-label={displayString('page.teams.invitePeopleInviteByEmail')}
                  data-testid="league-invite-email"
                  disabled={isInactiveLeague}
                  onChange={(event) => setInviteEmails(event.target.value)}
                  placeholder={displayString('page.teams.invitePeopleEmailListPlaceholder')}
                  value={inviteEmails}
                />
              </div>
              <Button
                data-testid="league-send-invite"
                disabled={sendInvites.isPending || splitEmailList(inviteEmails).length === 0 || isInactiveLeague}
                refusal={sendRefusal}
                type="submit"
              >
                {sendInvites.isPending ? displayString('page.teams.invitePeopleSending') : displayString('page.teams.invitePeopleSendInvites')}
              </Button>
            </div>
          </FormField>
          {inviteNotices.map((notice) => (
            <Notice data-testid="league-invite-notice" key={notice.message} tone={notice.tone}>{notice.message}</Notice>
          ))}
          {sendInvites.error ? (
            <Notice data-testid="league-invite-error" tone="danger">
              {sendErrorWords(sendInvites.error)}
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
              <div className="flex min-w-0 flex-[1_1_16rem]">
                <Input
                  aria-label={displayString('page.teams.invitePeopleJoinLink')}
                  data-testid="league-join-url"
                  as="code"
                  placeholder={displayString('page.teams.invitePeopleNoJoinLink')}
                  readOnly
                  value={joinUrl}
                />
              </div>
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
                  disabled={createJoinLink.isPending || isInactiveLeague}
                  onClick={() => void createJoinLink.run({ path: { id: leagueId }, body: {} })}
                  type="button"
                  variant="secondary"
                >
                  {createJoinLink.isPending ? displayString('page.teams.createTeamCreating') : joinLink ? displayString('page.teams.invitePeopleNewLink') : displayString('page.teams.invitePeopleCreateJoinLink')}
                </Button>
              </div>
            </div>
          </FormField>
          {joinLink ? (
            <Text as="p" data-testid="league-join-code" variant="meta">
              {displayString('page.teams.invitePeopleInviteCode', { code: joinLink.inviteCode })}
            </Text>
          ) : null}
          {createJoinLink.error ? (
            <Notice tone="danger">
              {extractErrorMessage(createJoinLink.error, { fallback: displayString('page.teams.invitePeopleWeCouldNot2') })}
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
