import { displayString } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { useParams } from 'react-router';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { Page, refusalOf } from '@/features/shared/ui';
import type { SendLeagueInvitationsResponse } from '@/lib/api';
import { InvitesJoinLinkSection } from './invites-join-link-section';
import { InvitesSkippedNotices } from './invites-skipped-notices';
import { InvitesWaitingSection } from './invites-waiting-section';

/** Commissioner tools › Invites: the league's join link, and the invites still waiting on an answer. */
export function InvitesPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { changeRefusal, league } = useLeagueContext(leagueCode);
  // What the last send answered, for the addresses it skipped: a toast would take them away too soon.
  const [lastSend, setLastSend] = useState<SendLeagueInvitationsResponse | null>(null);
  if (!league) return null;
  const refusal = refusalOf('LeagueChangeRefusal', changeRefusal);
  return (
    <Page header={{ title: displayString('page.teams.invitesInvites') }} testId="admin-invites-page">
      <InvitesJoinLinkSection leagueId={league.id} refusal={refusal} />
      {lastSend && <InvitesSkippedNotices answer={lastSend} />}
      <InvitesWaitingSection leagueId={league.id} onSent={setLastSend} refusal={refusal} />
    </Page>
  );
}
