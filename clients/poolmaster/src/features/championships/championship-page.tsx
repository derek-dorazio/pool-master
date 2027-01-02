import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { PlanFeature } from '@poolmaster/contract';
import { useParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { PlanLockedNotice } from '@/features/plans/components';
import { hasPlanFeature } from '@/features/plans/plan-features';
import { formatAndList, MetricGrid, MetricTile, QueryState, useDisplayPreferences } from '@/features/shared/ui';
import { ChampionshipContestsSection } from './championship-contests-section';
import { ChampionshipFinishesSection } from './championship-finishes-section';
import { ChampionshipSummarySection } from './championship-summary-section';
import { ChampionshipYearPage, type ChampionshipYearView } from './championship-year-page';
import { useChampionshipQuery } from './use-championship-query';

/**
 * Championship (#863): the league championship of the year across every sport. Its winners once
 * the year is over, who leads before; then the medal tiles, the finish matrix, and the year's
 * contests (#837), which a matrix count narrows to the contests behind it. On a plan without the
 * championship, the locked note instead (#948).
 */
export function ChampionshipPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  return (
    <ChampionshipYearPage testId="championship-page" yearPath={(year) => pathTo('championship', { leagueCode, year })}>
      {(view) => (hasPlanFeature(view.league, PlanFeature.CHAMPIONSHIP)
        ? <ChampionshipSections {...view} />
        : <PlanLockedNotice feature={PlanFeature.CHAMPIONSHIP} league={view.league} leagueCode={view.leagueCode} managesLeague={view.viewer.managesLeague} />)}
    </ChampionshipYearPage>
  );
}

/** The year's sections, over one read of its championship: they stand or fail together. */
function ChampionshipSections(view: ChampionshipYearView) {
  const { locale } = useDisplayPreferences();
  return (
    <QueryState
      error={displayString('page.championships.championshipWeCouldnT')}
      loading={displayString('page.championships.championshipLoadingTheChampionship')}
      query={useChampionshipQuery(view.league.id, view.year)}
      rows={3}
      size="tile"
      testId="championship"
    >
      {(championship) => (
        <>
          <ChampionshipSummarySection {...view} championship={championship} />
          <MetricGrid testId="championship-tiles">
            {championship.tiles.map(({ count, squads, tile }) => (
              <MetricTile
                helperText={squads.length ? formatAndList(squads.map((squad) => squad.squadName), locale) : displayString('page.championships.allYearsNobodyYet')}
                key={tile}
                label={enumLabel('ChampionshipTile', tile)}
                value={count}
              />
            ))}
          </MetricGrid>
          <ChampionshipFinishesSection {...view} championship={championship} />
          <ChampionshipContestsSection {...view} championship={championship} />
        </>
      )}
    </QueryState>
  );
}
