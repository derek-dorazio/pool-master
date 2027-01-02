import { PlanFeature } from '@poolmaster/contract';
import { useParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { PlanLockedNotice } from '@/features/plans/components';
import { hasPlanFeature } from '@/features/plans/plan-features';
import { ChampionshipYearPage } from './championship-year-page';
import { PerpetualTrophies } from './components';
import { TrophyCaseCupsSection } from './trophy-case-cups-section';

/**
 * Trophy case: the year's cups, and below them, every year, the league's perpetual trophies
 * (#874). Each part the league's plan lacks shows the locked note instead (#948).
 */
export function TrophyCasePage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  return (
    <ChampionshipYearPage testId="trophy-case-page" yearPath={(year) => pathTo('trophyCase', { leagueCode, year })}>
      {(view) => (
        <>
          {hasPlanFeature(view.league, PlanFeature.CUP_STANDINGS)
            ? <TrophyCaseCupsSection {...view} />
            : <PlanLockedNotice feature={PlanFeature.CUP_STANDINGS} league={view.league} leagueCode={view.leagueCode} managesLeague={view.viewer.managesLeague} />}
          {hasPlanFeature(view.league, PlanFeature.TROPHY_SHELF)
            ? <PerpetualTrophies leagueId={view.league.id} />
            : <PlanLockedNotice feature={PlanFeature.TROPHY_SHELF} league={view.league} leagueCode={view.leagueCode} managesLeague={view.viewer.managesLeague} />}
        </>
      )}
    </ChampionshipYearPage>
  );
}
