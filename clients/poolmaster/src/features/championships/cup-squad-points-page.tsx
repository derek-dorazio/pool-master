import { displayString } from '@poolmaster/contract/display-strings';
import { useParams } from 'react-router';
import { PlanFeature } from '@poolmaster/contract';
import { buildLeagueContestPath, buildLeaguePointsRacePath } from '@/features/leagues/league-routing';
import {
  Breadcrumbs,
  ErrorState,
  LoadingState,
  SectionCard,
  SectionEmpty,
  SectionRows,
  formatCupPoints,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { hasPlanFeature } from '@/features/plans/plan-features';
import { PlanLockedNotice } from '@/features/plans/components';
import { hasErrorCode } from '@/lib/errors';
import { ContestRow } from '@/features/contests/contest-row';
import { useChampionshipsRoute } from './use-championships-route';
import { useCupSquadPointsQuery } from './use-cups-query';

/**
 * One squad's points in a cup, counted contest by counted contest, each opening its leaderboard.
 * On a plan without cups, the locked note instead (#948).
 */
export function CupSquadPointsPage() {
  const { cupId = '', squadId = '' } = useParams<{ cupId: string; squadId: string }>();
  const { league, leagueCode, leagueId, viewer, year } = useChampionshipsRoute();
  const { locale } = useDisplayPreferences();
  const isInPlan = hasPlanFeature(league, PlanFeature.CUP_STANDINGS);
  const pointsQuery = useCupSquadPointsQuery(isInPlan ? leagueId : '', cupId, squadId);

  if (!isInPlan) {
    return <PlanLockedNotice league={league} feature={PlanFeature.CUP_STANDINGS} managesLeague={viewer.managesLeague} leagueCode={leagueCode} />;
  }
  if (pointsQuery.isLoading) {
    return <LoadingState body={displayString('page.championships.cupSquadLoadingCupPoints')} />;
  }
  if (pointsQuery.isError && !hasErrorCode(pointsQuery.error, 'CUP_NOT_FOUND')) {
    return <ErrorState body={displayString('page.championships.cupSquadWeCouldnT')} onRetry={() => void pointsQuery.refetch()} testId="cup-squad-points-error" />;
  }
  if (!pointsQuery.data) {
    return (
      <SectionCard testId="cup-squad-points-no-cup" title={displayString('page.championships.cupSquadCupNotFound')}>
        <SectionEmpty>{displayString('word.noSuchCup', { year })}</SectionEmpty>
      </SectionCard>
    );
  }
  const squadPoints = pointsQuery.data;

  return (
    <div className="space-y-4" data-testid="cup-squad-points">
      <Breadcrumbs
        items={[
          { href: buildLeaguePointsRacePath(leagueCode, year, cupId), label: squadPoints.cupName },
          { label: squadPoints.squadName },
        ]}
      />
      <SectionCard
        title={squadPoints.squadName}
        trailing={<span data-testid="cup-squad-points-total">{displayString('page.championships.cupPoints', { points: formatCupPoints(squadPoints.points, locale) })}</span>}
      >
        {squadPoints.contests.length ? (
          <SectionRows>
            {squadPoints.contests.map((contest) => (
              <ContestRow
                completedAt={contest.completedAt}
                key={contest.id}
                name={contest.name}
                note={contest.displayPlace
                  ? displayString('page.championships.placeOf', { place: contest.displayPlace, n: contest.rankedEntryCount })
                  : displayString('page.championships.cupSquadNoEntry')}
                startsAt={null}
                testId={`cup-squad-contest-${contest.id}`}
                to={contest.contestId === null ? null : buildLeagueContestPath(leagueCode, contest.contestId)}
                trailing={displayString('page.championships.cupPoints', { points: formatCupPoints(contest.points, locale) })}
              />
            ))}
          </SectionRows>
        ) : (
          <SectionEmpty>{displayString('page.championships.cupSquadNoContestIn')}</SectionEmpty>
        )}
      </SectionCard>
    </div>
  );
}
