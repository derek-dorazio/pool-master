import { CupContestCount, CupStatus, PlanFeature } from '@poolmaster/contract';
import { cupWords, displayString } from '@poolmaster/contract/display-strings';
import { useCallback, useMemo } from 'react';
import { Link, Navigate, useParams } from 'react-router';
import type { CupDto } from '@/lib/api';
import { isRefusal } from '@/lib/errors';
import { buildLeagueCupSquadPath, buildLeaguePointsRaceIndexPath, buildLeaguePointsRacePath, buildLeagueTrophyCasePath } from '@/features/leagues/league-routing';
import { Button, Chip, ErrorState, formatCupPoints, formatDateDisplay, formatDateTimeDisplay, formatPlace, LoadingState, MetricGrid, MetricTile, SectionCard, SectionEmpty, Text, useDisplayPreferences } from '@/features/shared/ui';
import { hasPlanFeature } from '@/features/plans/plan-features';
import { PlanLockedNotice } from '@/features/plans/components';
import { buildPodium } from './championship-view';
import { CupContestList } from './cup-contest-list';
import { CupRaceChart } from './components';
import { CupStandingsGrid } from './cup-standings-grid';
import {
  buildRaceSeries,
  cupLeaders,
  cupOfOldLink,
  cupsOnShow,
  describeCupCrowning,
  describeProjection,
  nextContestToCount,
} from './cup-view';
import { Podium } from './podium';
import { useChampionshipsRoute } from './use-championships-route';
import { useCupProjectionQuery, useSeasonCupsQuery } from './use-cups-query';

/** The year's cups as chips, one per cup, scrolling sideways when there are many. */
function CupChips({ cups, leagueCode, selectedId, year }: { cups: CupDto[]; leagueCode: string; selectedId: string; year: number }) {
  return (
    <nav aria-label={displayString('page.championships.pointsRaceSportsLeagueCups')} className="flex gap-2 overflow-x-auto pb-1">
      {cups.map((cup) => {
        const isSelected = cup.id === selectedId;
        return (
          <Link
            aria-current={isSelected ? 'page' : undefined}
            className="shrink-0"
            data-testid={`cup-chip-${cup.id}`}
            key={cup.id}
            to={buildLeaguePointsRacePath(leagueCode, year, cup.id)}
          >
            <Chip tone={isSelected ? 'final' : 'neutral'}>{`${cup.sportLeagueName} ${cupWords(cup).name}`}</Chip>
          </Link>
        );
      })}
    </nav>
  );
}

/** Leader or champion, the viewer's place, and while the cup's season runs the contest that counts next. */
function CupStatTiles({ cup, isSeasonOver, mySquadId }: { cup: CupDto; isSeasonOver: boolean; mySquadId: string | null }) {
  const displayPreferences = useDisplayPreferences();
  const leaders = cupLeaders(cup);
  const leaderPoints = leaders[0]?.points ?? 0;
  const mine = cup.standings.find((row) => row.squadId === mySquadId);
  const next = nextContestToCount(cup);
  const isCrowned = cup.status === CupStatus.CROWNED;

  return (
    <MetricGrid>
      <MetricTile
        helperText={leaders.length ? displayString('page.championships.cupPoints', { points: formatCupPoints(leaderPoints, displayPreferences.locale) }) : undefined}
        label={isCrowned ? (leaders.length > 1 ? displayString('page.championships.championshipChampions') : displayString('page.championships.championshipChampion')) : isSeasonOver ? displayString('page.championships.pointsRaceFinished1st') : displayString('page.championships.pointsRaceLeader')}
        value={leaders.length ? leaders.map((row) => row.squadName).join(', ') : displayString('page.championships.allYearsNobodyYet')}
      />
      {mine ? (
        <MetricTile
          helperText={!leaders.length
            ? undefined
            : mine.position === 1 ? displayString('page.championships.pointsRaceInTheLead') : displayString('page.championships.raceBehind', { points: formatCupPoints(leaderPoints - mine.points, displayPreferences.locale) })}
          label={displayString('page.championships.pointsRaceYou')}
          value={formatPlace(mine)}
        />
      ) : null}
      {isCrowned || isSeasonOver ? null : (
        <MetricTile
          helperText={next
            ? next.count === CupContestCount.LIVE ? displayString('page.championships.pointsRaceLiveNow') : displayString('page.championships.raceStarts', { when: formatDateDisplay(next.firstEventStartsAt, displayPreferences) })
            : undefined}
          label={displayString('page.championships.pointsRaceNextToCount')}
          value={next?.name ?? displayString('page.championships.raceEveryFinal')}
        />
      )}
    </MetricGrid>
  );
}

/**
 * An old Points race link, which named a cup by its sports league (#2036): opens that sports
 * league's Season Cup of the year by its id, or the Points race when the year has none (or the
 * plan has no cups, where the Points race shows its locked note).
 */
export function PointsRaceOldLinkRedirect() {
  const { sportLeagueId = '', squadId } = useParams<{ sportLeagueId: string; squadId?: string }>();
  const { league, leagueCode, leagueId, year } = useChampionshipsRoute();
  const isInPlan = hasPlanFeature(league, PlanFeature.CUP_STANDINGS);
  const cupsQuery = useSeasonCupsQuery(isInPlan ? leagueId : '', year);
  if (isInPlan && cupsQuery.isLoading) {
    return <LoadingState body={displayString('page.championships.pointsRaceLoadingThePoints')} />;
  }
  const cup = cupOfOldLink(cupsQuery.data ?? [], sportLeagueId);
  if (!cup) {
    return <Navigate replace to={buildLeaguePointsRaceIndexPath(leagueCode, year)} />;
  }
  return <Navigate replace to={squadId ? buildLeagueCupSquadPath(leagueCode, year, cup.id, squadId) : buildLeaguePointsRacePath(leagueCode, year, cup.id)} />;
}

/**
 * Points race: one cup's standings, how the top squads got there, and every contest it counts; a
 * crowned cup's podium above its frozen standings. Cups crown on their own once every event they
 * cover is over and every contest they count is final (#2036). While a contest it counts is live,
 * a button works out a greyed "If it ended now" column once per press. A squad opens its points contest by
 * contest; a contest opens its leaderboard. On a plan without cups, the locked note instead (#948).
 */
export function PointsRacePage() {
  const displayPreferences = useDisplayPreferences();
  const { cupId } = useParams<{ cupId: string }>();
  const { league, leagueCode, leagueId, viewer, year } = useChampionshipsRoute();
  const isInPlan = hasPlanFeature(league, PlanFeature.CUP_STANDINGS);
  const cupsQuery = useSeasonCupsQuery(isInPlan ? leagueId : '', year);
  const squadPath = useCallback(
    (squadId: string) => buildLeagueCupSquadPath(leagueCode, year, cupId ?? '', squadId),
    [leagueCode, cupId, year],
  );
  // poolmaster-allow-list-lookup: a league's cups for one year, a few per sport league
  const cup = cupsQuery.data?.find((candidate) => candidate.id === cupId);
  const projectionQuery = useCupProjectionQuery(leagueId, cup?.id ?? '');
  // Once no counted contest is live, the standings hold what the projection guessed at.
  const projection = cup?.isProjectionOffered ? projectionQuery.data : undefined;
  const projectedBySquad = useMemo(
    () => (projection?.contests.length ? new Map(projection.standings.map((row) => [row.squadId, row])) : undefined),
    [projection],
  );

  const showProjection = async () => {
    const { data, error } = await projectionQuery.refetch();
    // The live contest ended since the cup was read, and may have crowned it, which refuses a projection: the cup's standings hold the result, so read them again.
    if (data?.contests.length === 0 || isRefusal(error)) void cupsQuery.refetch();
  };

  if (!isInPlan) {
    return <PlanLockedNotice league={league} feature={PlanFeature.CUP_STANDINGS} managesLeague={viewer.managesLeague} leagueCode={leagueCode} />;
  }
  if (cupsQuery.isLoading) {
    return <LoadingState body={displayString('page.championships.pointsRaceLoadingThePoints')} />;
  }
  if (cupsQuery.isError) {
    return <ErrorState body={displayString('page.championships.pointsRaceWeCouldnT')} onRetry={() => void cupsQuery.refetch()} testId="points-race-error" />;
  }
  // The chips offer the cups on show; a link straight to another cup still opens it.
  const allCups = cupsQuery.data ?? [];
  const cups = cupsOnShow(allCups);
  const firstCup = cups.at(0);
  if (!cupId) {
    return firstCup
      ? <Navigate replace to={buildLeaguePointsRacePath(leagueCode, year, firstCup.id)} />
      : (
        <SectionCard help={displayString('word.cupsHelp')} testId="points-race-empty" title={displayString('page.championships.pointsRaceNoCupsYet')}>
          <SectionEmpty>{displayString('word.noCupsYet')}</SectionEmpty>
        </SectionCard>
      );
  }
  if (!cup) {
    return (
      <SectionCard
        footer={{ label: displayString('page.championships.historyTrophyCase'), testId: 'points-race-trophy-case', to: buildLeagueTrophyCasePath(leagueCode, year) }}
        testId="points-race-no-cup"
        title={displayString('page.championships.cupSquadCupNotFound')}
      >
        <SectionEmpty>{displayString('word.noSuchCup', { year })}</SectionEmpty>
      </SectionCard>
    );
  }
  const isSeasonOver = cup.isOver;
  const isCrowned = cup.status === CupStatus.CROWNED;
  const words = cupWords(cup);
  const crowning = describeCupCrowning(cup, displayPreferences);

  return (
    <div className="space-y-6" data-testid="points-race">
      <CupChips cups={cups.includes(cup) ? cups : [...cups, cup]} leagueCode={leagueCode} selectedId={cup.id} year={year} />
      <SectionCard
        // How to read the greyed projected column while contests are live; else what the cup is.
        help={projection && projectedBySquad ? describeProjection(projection, displayPreferences.locale) : words.help ?? words.description}
        padded
        title={cup.name}
        titleTestId="points-race-cup-title"
        trailing={(
          <span data-testid="points-race-summary">
            {crowning ? `${cup.sportLeagueName} · ${crowning}` : cup.sportLeagueName}
          </span>
        )}
      >
        {isCrowned
          ? <Podium focusSquadId={viewer.mySquadId} steps={buildPodium(cup.standings)} testId="cup-podium" />
          : null}
        <CupStatTiles cup={cup} isSeasonOver={isSeasonOver} mySquadId={viewer.mySquadId} />
        {cup.isProjectionOffered ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button data-testid="cup-projection-show" isLoading={projectionQuery.isFetching} onClick={() => void showProjection()} size="sm" variant="secondary">
              {displayString('page.championships.pointsRaceShowIfItEnded')}
            </Button>
            {projectedBySquad && projection ? (
              <Text as="span" data-testid="cup-projection-as-of" tone="muted">
                {displayString('page.championships.pointsRaceWorkedOutAt', { when: formatDateTimeDisplay(projection.asOf, displayPreferences) })}
              </Text>
            ) : null}
          </div>
        ) : null}
        {cup.isProjectionOffered && projectionQuery.isError ? (
          <ErrorState body={displayString('page.championships.pointsRaceWeCouldnT2')} onRetry={() => void showProjection()} size="inline" testId="cup-projection-error" />
        ) : null}
        <CupStandingsGrid
          focusSquadId={viewer.mySquadId}
          projection={projectedBySquad}
          rows={cup.standings}
          showMovement={!isSeasonOver}
          squadPath={squadPath}
        />
      </SectionCard>
      <SectionCard help={displayString('page.championships.pointsRaceTheTopFive')} padded title={displayString('page.championships.pointsRaceTheRaceSo')}>
        <CupRaceChart focusSquadId={viewer.mySquadId} series={buildRaceSeries(cup)} />
      </SectionCard>
      <SectionCard title={displayString('page.championships.pointsRaceContestsInThis')}>
        <CupContestList contests={cup.contests} leagueCode={leagueCode} />
      </SectionCard>
    </div>
  );
}
