import { displayString } from '@poolmaster/contract/display-strings';
import { FactList, SectionCard, WebAddressBox, actionOf, formatNumber, useDisplayPreferences, type StatedRefusal } from '@/features/shared/ui';
import { newJoinLinkWrite } from './invitation-writes';
import { inviteUrl } from './invite-url';
import { joinLinkQueryOptions } from '../use-league-invitations-query';

/**
 * The league's join link, in full with Copy, its invite code, which a commissioner can read out
 * for the box that joins by code, and how many people have joined with it. A new link can be made
 * at any time; the links before it keep working until each is cancelled.
 */
export function InvitesJoinLinkSection({ leagueId, refusal }: { leagueId: string; refusal: StatedRefusal | null }) {
  const { locale } = useDisplayPreferences();
  return (
    <SectionCard
      empty={{ when: (joinLink) => joinLink === null, words: displayString('page.teams.joinLinkNone') }}
      help={displayString('page.teams.joinLinkHelp')}
      padded
      reads={joinLinkQueryOptions(leagueId)}
      rows={1}
      testId="league-join-link"
      title={displayString('page.teams.joinLink')}
      trailing={[actionOf.runs({
        action: { write: newJoinLinkWrite, request: { path: { id: leagueId }, body: {} } },
        label: displayString('page.teams.joinLinkNew'),
        refusal,
        testId: 'league-create-join-url',
      })]}
    >
      {(joinLink) => joinLink && (
        <>
          <WebAddressBox isLive testId="league-join-url" url={inviteUrl(joinLink.inviteCode)} />
          <FactList
            columns={2}
            facts={[
              { id: 'code', label: displayString('page.teams.joinLinkCode'), testId: 'league-join-code', value: joinLink.inviteCode },
              { id: 'joined', label: displayString('page.teams.joinLinkJoined'), testId: 'league-join-count', value: formatNumber(joinLink.currentUses, locale) },
            ]}
            layout="columns"
          />
        </>
      )}
    </SectionCard>
  );
}
