import { displayString } from '@poolmaster/contract/display-strings';
import { PlanFeature } from '@poolmaster/contract';
import { buildLeaguePointsRacePath } from '@/features/leagues/league-routing';
import { hasPlanFeature } from '@/features/plans/plan-features';
import { PlanLockedNotice } from '@/features/plans/components';
import { ErrorState, LoadingState, SectionCard, SectionEmpty, SectionRow, SectionRows, useDisplayPreferences } from '@/features/shared/ui';
import { CrownedCupBanners } from './crowned-cup-banners';

import { PerpetualTrophies } from './components';
import { useChampionshipsRoute } from './use-championships-route';
import { cupsOnShow, describeCupCrowning, describeCupStanding } from './cup-view';
import { useSeasonCupsQuery } from './use-cups-query';

/**
 * Trophy case: a row per cup of the year on show, with its leader or champion, the viewer's place
 * and when it crowns. A cup crowned in the last few days is announced above (#2036).
 * Below them, every year, the league's perpetual trophies (#874). Each part the league's plan
 * lacks shows the locked note instead (#948).
 */
export function TrophyCasePage() {
  const { league, leagueCode, leagueId, viewer } = useChampionshipsRoute();
  return (
    <div className="space-y-6">
      {hasPlanFeature(league, PlanFeature.CUP_STANDINGS)
        ? <SeasonCups />
        : <PlanLockedNotice league={league} feature={PlanFeature.CUP_STANDINGS} managesLeague={viewer.managesLeague} leagueCode={leagueCode} />}
      {hasPlanFeature(league, PlanFeature.TROPHY_SHELF)
        ? <PerpetualTrophies leagueId={leagueId} />
        : <PlanLockedNotice league={league} feature={PlanFeature.TROPHY_SHELF} managesLeague={viewer.managesLeague} leagueCode={leagueCode} />}
    </div>
  );
}

function SeasonCups() {
  const { leagueCode, leagueId, viewer, year } = useChampionshipsRoute();
  const displayPreferences = useDisplayPreferences();
  const cupsQuery = useSeasonCupsQuery(leagueId, year);

  if (cupsQuery.isLoading) {
    return <LoadingState body={displayString('page.championships.trophyCaseLoadingCups')} />;
  }
  if (cupsQuery.isError) {
    return <ErrorState body={displayString('page.championships.pointsRaceWeCouldnT')} onRetry={() => void cupsQuery.refetch()} testId="trophy-case-error" />;
  }
  const cups = cupsOnShow(cupsQuery.data ?? []);
  const title = displayString('page.championships.trophyCaseYearCups', { year });
  if (!cups.length) {
    return (
      <SectionCard help={displayString('word.cupsHelp')} title={title}>
        <SectionEmpty testId="trophy-case-empty">{displayString('word.noCupsYet')}</SectionEmpty>
      </SectionCard>
    );
  }
  return (
    <div className="space-y-4" data-testid="trophy-case">
      <CrownedCupBanners cups={cups} />
      <SectionCard help={displayString('word.cupsHelp')} title={title}>
        <SectionRows>
          {cups.map((cup) => (
            <SectionRow
              facts={describeCupStanding(cup, { squadId: viewer.mySquadId, isViewer: true }, displayPreferences.locale)}
              key={cup.id}
              name={cup.name}
              note={describeCupCrowning(cup, displayPreferences) ?? undefined}
              testId={`cup-card-${cup.id}`}
              to={buildLeaguePointsRacePath(leagueCode, year, cup.id)}
            />
          ))}
        </SectionRows>
      </SectionCard>
    </div>
  );
}
