import { PlanFeature } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { useParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { PlanLockedNotice } from '@/features/plans/components';
import { hasPlanFeature } from '@/features/plans/plan-features';
import { SectionCard } from '@/features/shared/ui';
import { ChampionshipYearPage, type ChampionshipYearView } from './championship-year-page';
import { CupSquadContests } from './cup-squad-contests';
import { cupSquadPointsQueryOptions } from './use-cups-query';

/**
 * One squad's points in a cup, counted contest by counted contest, each opening its leaderboard.
 * On a plan without cups, the locked note instead (#948).
 */
export function CupSquadPointsPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  return (
    <ChampionshipYearPage testId="cup-squad-points" yearPath={(year) => pathTo('pointsRace', { leagueCode, year })}>
      {(view) => (hasPlanFeature(view.league, PlanFeature.CUP_STANDINGS)
        ? <SquadPoints {...view} />
        : <PlanLockedNotice feature={PlanFeature.CUP_STANDINGS} league={view.league} leagueCode={view.leagueCode} managesLeague={view.viewer.managesLeague} />)}
    </ChampionshipYearPage>
  );
}

function SquadPoints({ league, leagueCode }: ChampionshipYearView) {
  const { cupId = '', squadId = '' } = useParams<{ cupId: string; squadId: string }>();
  return (
    <SectionCard
      bare
      failed={displayString('page.championships.cupSquadWeCouldnT')}
      loading={displayString('page.championships.cupSquadLoadingCupPoints')}
      reads={cupSquadPointsQueryOptions(league.id, cupId, squadId)}
      testId="cup-squad-points-section"
      title={displayString('page.pageNames.cupSquadPoints')}
    >
      {(squadPoints) => <CupSquadContests leagueCode={leagueCode} squadPoints={squadPoints} />}
    </SectionCard>
  );
}
