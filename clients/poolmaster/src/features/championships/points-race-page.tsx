import { PlanFeature } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { Navigate, useParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { PlanLockedNotice } from '@/features/plans/components';
import { hasPlanFeature } from '@/features/plans/plan-features';
import { QueryState, SectionCard, SectionEmpty, WinnersBanner, formatCupPointsCount, useDisplayPreferences } from '@/features/shared/ui';
import { CupRaceChart } from './components';
import { ChampionshipYearPage, type ChampionshipYearView } from './championship-year-page';
import { CupContestList } from './cup-contest-list';
import { CupStandingsSection } from './cup-standings-section';
import { buildRaceSeries, cupsOnShow, sportLeagueDefaultCup } from './cup-view';
import { useSeasonCupsQuery } from './use-cups-query';

/**
 * Points race: one cup's standings, how the top squads got there, and every contest it counts; a
 * crowned cup's winners above its frozen standings. Cups crown on their own once every event they
 * cover is over and every contest they count is final (#2036). A squad opens its points contest by
 * contest; a contest opens its leaderboard. On a plan without cups, the locked note instead (#948).
 */
export function PointsRacePage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  return (
    <ChampionshipYearPage testId="points-race" yearPath={(year) => pathTo('pointsRace', { leagueCode, year })}>
      {(view) => (hasPlanFeature(view.league, PlanFeature.CUP_STANDINGS)
        ? <PointsRace {...view} />
        : <PlanLockedNotice feature={PlanFeature.CUP_STANDINGS} league={view.league} leagueCode={view.leagueCode} managesLeague={view.viewer.managesLeague} />)}
    </ChampionshipYearPage>
  );
}

/** The year's cups, and the sections of the one the address names. */
function PointsRace(view: ChampionshipYearView) {
  const { cupId } = useParams<{ cupId: string }>();
  const cupsQuery = useSeasonCupsQuery(view.league.id, view.year);
  return (
    <QueryState
      error={displayString('page.championships.pointsRaceWeCouldnT')}
      loading={displayString('page.championships.pointsRaceLoadingThePoints')}
      query={cupsQuery}
      rows={3}
      size="tile"
      testId="points-race"
    >
      {(cups) => <ChosenCup {...view} cupId={cupId} cups={cups} onOutdated={() => void cupsQuery.refetch()} />}
    </QueryState>
  );
}

function ChosenCup({ cupId, cups, onOutdated, ...view }: ChampionshipYearView & {
  cupId: string | undefined;
  cups: NonNullable<ReturnType<typeof useSeasonCupsQuery>['data']>;
  onOutdated: () => void;
}) {
  const preferences = useDisplayPreferences();
  const { leagueCode, viewer, year } = view;
  // The picker offers the cups on show; a link straight to another cup still opens it.
  const shown = cupsOnShow(cups);
  if (!cupId) {
    const first = shown.at(0);
    return first
      ? <Navigate replace to={pathTo('cupPointsRace', { leagueCode, year, cupId: first.id })} />
      : (
        <SectionCard help={displayString('word.cupsHelp')} testId="points-race-empty" title={displayString('page.championships.pointsRaceNoCupsYet')}>
          <SectionEmpty>{displayString('word.noCupsYet')}</SectionEmpty>
        </SectionCard>
      );
  }
  const cup = cups.find((candidate) => candidate.id === cupId);
  if (!cup) {
    return (
      <SectionCard
        footer={{ label: displayString('page.championships.historyTrophyCase'), testId: 'points-race-trophy-case', to: pathTo('trophyCase', { leagueCode, year }) }}
        testId="points-race-no-cup"
        title={displayString('page.championships.cupSquadCupNotFound')}
      >
        <SectionEmpty>{displayString('word.noSuchCup', { year })}</SectionEmpty>
      </SectionCard>
    );
  }
  const mine = cup.standings.find((row) => row.squadId === viewer.mySquadId);
  return (
    <>
      {cup.crownedAt ? (
        <WinnersBanner
          kind="cup"
          rows={cup.standings.map((row) => ({
            id: row.squadId,
            name: row.squadName,
            podiumPlace: row.podiumPlace,
            score: { kind: 'text', text: formatCupPointsCount(row.points, preferences.locale) },
          }))}
          testId="cup-winners"
          yourFinish={mine ? { entryCount: cup.standings.length, rows: [mine] } : null}
        />
      ) : null}
      <CupStandingsSection
        choices={shown.includes(cup) ? shown : [...shown, cup]}
        cup={cup}
        // A projection belongs to one cup, so another cup starts without one.
        key={cup.id}
        leagueCode={leagueCode}
        mySquadId={viewer.mySquadId}
        onOutdated={onOutdated}
        year={year}
      />
      <SectionCard help={displayString('page.championships.pointsRaceTheTopFive')} padded title={displayString('page.championships.pointsRaceTheRaceSo')}>
        <CupRaceChart focusSquadId={viewer.mySquadId} series={buildRaceSeries(cup)} />
      </SectionCard>
      <SectionCard title={displayString('page.championships.pointsRaceContestsInThis')}>
        <CupContestList contests={cup.contests} leagueCode={leagueCode} />
      </SectionCard>
    </>
  );
}

/**
 * An old Points race link, which named a cup by its sports league (#2036): opens the cup the API
 * marks as that sports league's default, or the Points race when the year has none (or the plan
 * has no cups, where the Points race shows its locked note).
 */
export function PointsRaceOldLinkRedirect() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  return (
    <ChampionshipYearPage testId="points-race" yearPath={(year) => pathTo('pointsRace', { leagueCode, year })}>
      {(view) => (hasPlanFeature(view.league, PlanFeature.CUP_STANDINGS)
        ? <OldLink {...view} />
        : <Navigate replace to={pathTo('pointsRace', { leagueCode, year: view.year })} />)}
    </ChampionshipYearPage>
  );
}

function OldLink({ league, leagueCode, year }: ChampionshipYearView) {
  const { sportLeagueId = '', squadId } = useParams<{ sportLeagueId: string; squadId?: string }>();
  return (
    <QueryState
      error={displayString('page.championships.pointsRaceWeCouldnT')}
      loading={displayString('page.championships.pointsRaceLoadingThePoints')}
      query={useSeasonCupsQuery(league.id, year)}
      testId="points-race"
    >
      {(cups) => {
        const cup = sportLeagueDefaultCup(cups, sportLeagueId);
        if (!cup) return <Navigate replace to={pathTo('pointsRace', { leagueCode, year })} />;
        return (
          <Navigate
            replace
            to={squadId ? pathTo('cupSquadPoints', { leagueCode, year, cupId: cup.id, squadId }) : pathTo('cupPointsRace', { leagueCode, year, cupId: cup.id })}
          />
        );
      }}
    </QueryState>
  );
}
