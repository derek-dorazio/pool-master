import { useCallback } from 'react';
import { useSearchParams } from 'react-router';
import { Trophy } from 'lucide-react';
import { PlanFeature } from '@poolmaster/contract';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import { hasPlanFeature } from '@/features/plans/plan-features';
import { PlanLockedNotice } from '@/features/plans/plan-locked-notice';
import { Button, ErrorState, Eyebrow, Icon, LoadingState, MetricGrid, MetricTile, SectionCard, SectionNote, useDisplayPreferences } from '@/features/shared/ui';
import { describeYearClose } from './championship-year';
import { joinNames } from './cup-view';
import { ChampionshipContestList } from './championship-contest-list';
import { ChampionshipStandingsGrid } from './championship-standings-grid';
import {
  buildPodium,
  describeChampionshipStanding,
  describeContestResultFilter,
  parseContestResultFilter,
  type ContestResultFilter,
} from './championship-view';
import { Podium } from './podium';
import { useChampionshipQuery, useLeagueProfileNames, useSquadCountedContestsQuery, useYearContestsQuery } from './use-championship-query';
import { useChampionshipsRoute } from './use-championships-route';

/**
 * Championship (#863): the league championship of the year across every sport. The trophy and
 * podium once the year is over, the leader before; then the medal tiles, the finish matrix, and
 * the year's contests (#837), which a matrix count narrows to the contests behind it. On a plan
 * without the championship, the locked note instead (#948).
 */
export function ChampionshipPage() {
  const { calendar, league, leagueCode, leagueId, viewer, year } = useChampionshipsRoute();
  const preferences = useDisplayPreferences();
  const { locale } = preferences;
  const isInPlan = hasPlanFeature(league, PlanFeature.CHAMPIONSHIP);
  const championshipQuery = useChampionshipQuery(isInPlan ? leagueId : '', year);
  // The league's profiles score the year while it is open; a year that is over keeps its own.
  const profileNames = useLeagueProfileNames(isInPlan && championshipQuery.data?.isOver === false ? league ?? null : null, year);
  const [searchParams, setSearchParams] = useSearchParams();
  const filter = parseContestResultFilter(searchParams, championshipQuery.data?.standings ?? [], championshipQuery.data?.matrixPlaces ?? 0);
  // The list waits for the standings, so a filter in the link is checked before it is asked for.
  const listLeagueId = championshipQuery.data ? leagueId : '';
  const yearContestsQuery = useYearContestsQuery(listLeagueId, year, filter === null);
  const squadContestsQuery = useSquadCountedContestsQuery(listLeagueId, year, filter?.squadId ?? null, filter?.place ?? null);
  const contestsQuery = filter === null ? yearContestsQuery : squadContestsQuery;
  const chooseFilter = useCallback((next: ContestResultFilter | null) => {
    setSearchParams(next === null ? {} : { squad: next.squadId, ...(next.place === null ? {} : { place: String(next.place) }) }, { replace: true });
  }, [setSearchParams]);

  if (!isInPlan) {
    return <PlanLockedNotice feature={PlanFeature.CHAMPIONSHIP} managesLeague={viewer.managesLeague} leagueCode={leagueCode} />;
  }
  if (championshipQuery.isLoading) {
    return <LoadingState body={displayString('page.championships.championshipLoadingTheChampionship')} />;
  }
  if (championshipQuery.isError || !championshipQuery.data) {
    return <ErrorState body={displayString('page.championships.championshipWeCouldnT')} onRetry={() => void championshipQuery.refetch()} testId="championship-error" />;
  }
  const championship = championshipQuery.data;
  const filteredSquadName = championship.standings.find((row) => row.squadId === filter?.squadId)?.squadName ?? '';
  const podium = championship.isOver ? buildPodium(championship.standings) : [];
  const yearClose = championship.isOver ? null : describeYearClose(calendar, year, preferences);

  return (
    <div className="space-y-6" data-testid="championship">
      <SectionCard
        padded
        testId="championship-summary"
        title={championship.name}
        titleTestId="championship-name"
      >
        <div className="flex flex-col items-center gap-3 text-center">
          {championship.isOver ? <Icon icon={Trophy} size={56} tone="primary" /> : null}
          {championship.isOver && podium.length ? (
            <Eyebrow tone="muted">
              {(podium[0]?.squads.length ?? 0) > 1 ? displayString('page.championships.championshipChampions') : displayString('page.championships.championshipChampion')}
            </Eyebrow>
          ) : null}
          <SectionNote testId="championship-standing" tone="default">{describeChampionshipStanding(championship, locale)}</SectionNote>
          {yearClose === null ? null : <SectionNote testId="championship-closes" tone="muted">{yearClose}</SectionNote>}
          {podium.length ? (
            <div className="w-full max-w-sm pt-2">
              <Podium focusSquadId={viewer.mySquadId} steps={podium} testId="championship-podium" />
            </div>
          ) : null}
        </div>
      </SectionCard>

      <MetricGrid>
        {championship.tiles.map((tile) => (
          <div data-testid={`championship-tile-${tile.tile}`} key={tile.tile}>
            <MetricTile
              helperText={tile.squads.length ? joinNames(tile.squads.map((squad) => squad.squadName)) : displayString('page.championships.allYearsNobodyYet')}
              label={enumLabel('ChampionshipTile', tile.tile)}
              value={tile.count}
            />
          </div>
        ))}
      </MetricGrid>

      <SectionCard
        help={league ? (
          <>
            {championship.isOver
              ? displayString('page.championships.championshipThisYearIs')
              : displayString('page.championships.championshipProfiles', { points: profileNames.points ?? '…', counted: profileNames.championship ?? '…' })}
            {' '}{displayString('page.championships.championshipEveryCountsSame')}
          </>
        ) : undefined}
        padded
        title={displayString('page.championships.championshipFinishesIn', { year })}
        trailing={(
          <span data-testid="championship-progress">
            {displayString('page.championships.championshipFinal', { count: championship.contestsCounted })}
          </span>
        )}
      >
        <ChampionshipStandingsGrid filter={filter} focusSquadId={viewer.mySquadId} onFilter={chooseFilter} places={championship.matrixPlaces} rows={championship.standings} />
      </SectionCard>

      <SectionCard
        help={filter ? undefined : displayString('page.championships.championshipTapACount')}
        title={describeContestResultFilter(filter, filteredSquadName, year)}
        titleTestId="championship-contests-heading"
        trailing={filter ? (
          <Button data-testid="championship-contests-clear" onClick={() => chooseFilter(null)} size="sm" type="button" variant="subtle">
            {displayString('page.championships.yearShowEveryContest')}
          </Button>
        ) : null}
      >
        {contestsQuery.isError ? (
          <ErrorState body={displayString('page.championships.championshipWeCouldnT2')} onRetry={() => void contestsQuery.refetch()} size="inline" testId="championship-contests-error" />
        ) : !contestsQuery.data ? (
          <LoadingState rows={3} body={displayString('page.championships.championshipLoadingTheYear')} size="inline" />
        ) : (
          <ChampionshipContestList
            contests={contestsQuery.data}
            emptyBody={displayString('page.championships.championshipNoneFinal', { year })}
            leagueCode={leagueCode}
          />
        )}
      </SectionCard>
    </div>
  );
}
