import { displayString } from '@poolmaster/contract/display-strings';
import { Navigate, useParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { leagueContextQueryOptions, useLeagueContext } from '@/features/leagues/use-league-context';
import { PageByRead } from '@/features/shared/ui';
import { championshipCalendarQueryOptions } from './use-championship-query';

/**
 * Championships with no year opens the league's current championship year (#2021): the earliest
 * open year with a live contest, as the API decides. A league with no year at all opens All years,
 * and one that is not there, or that the viewer may not read, leads back to Welcome.
 */
export function ChampionshipsRedirect() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { league: known } = useLeagueContext(leagueCode);
  return (
    <PageByRead
      failed={displayString('page.championships.championshipsLayoutWeCouldnT')}
      loading={displayString('page.championships.championshipsLayoutLoadingChampionships')}
      reads={{ league: leagueContextQueryOptions(leagueCode), calendar: championshipCalendarQueryOptions(known?.id ?? '') }}
      testId="championships"
      wayBack={{
        league: { back: { label: displayString('page.leagues.contextGuardBackToWelcome'), to: pathTo('welcome') } },
        calendar: { back: { label: displayString('page.contests.pendingBackToLeague'), to: pathTo('leagueHome', { leagueCode }) } },
      }}
    >
      {({ calendar: { currentYear } }) => (
        <Navigate replace to={currentYear === null ? pathTo('allYears', { leagueCode }) : pathTo('championship', { leagueCode, year: currentYear })} />
      )}
    </PageByRead>
  );
}
