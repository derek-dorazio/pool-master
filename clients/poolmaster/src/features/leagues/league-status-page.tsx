import { useParams } from 'react-router';
import { displayString } from '@poolmaster/contract/display-strings';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { Page } from '@/features/shared/ui';
import { LeagueDangerZone } from './league-danger-zone';
import { leagueContextQueryOptions } from './use-league-context';

/** League settings › League status: inactivate the league, activate it again, or delete it. */
export function LeagueStatusPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  return (
    <Page
      header={() => ({ title: displayString('page.pageNames.leagueStatus') })}
      reads={leagueContextQueryOptions(leagueCode)}
      testId="league-status-page"
      wayBack={{ back: { label: displayString('page.leagues.contextGuardBackToWelcome'), to: pathTo('welcome') } }}
    >
      {({ league }) => <LeagueDangerZone league={league} />}
    </Page>
  );
}
