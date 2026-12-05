import { displayString } from '@poolmaster/shared/display-strings';
import { PlanFeature } from '@poolmaster/shared/domain';
import { Trophy } from 'lucide-react';
import { useLocation, useSearchParams } from 'react-router';
import type { SquadDto } from '@/lib/api';
import { buildLeagueChampionshipsPath, buildLeaguePointsRacePath } from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { hasPlanFeature } from '@/features/plans/plan-features';
import { PlanLockedNotice } from '@/features/plans/plan-locked-notice';
import { ErrorState, Icon, LoadingState, MetricGrid, MetricTile, SectionBody, SectionCard, SectionEmpty, SectionNote, SectionRow, SectionRows, YearPicker } from '@/features/shared/ui';
import { historyYearTitle } from './championship-view';
import { SquadPerpetualPlates } from './perpetual-trophies';
import { RecurringContestHistory } from './recurring-contest-history';
import { SquadRecords } from './record-book';
import { championshipYearsOffered, isChampionshipYearClosed, openChampionshipYears, parseChampionshipYearParam } from './championship-year';
import { SquadYearSection } from './squad-year-section';
import { describeSquadTrophy, describeSquadYearLine, isChampionshipTrophy, squadYearsPlaced } from './squad-year-view';
import { platesWonBy } from './perpetual-trophy-view';
import { useChampionshipCalendarQuery, usePerpetualTrophiesQuery, useSquadHistoryQuery, useSquadYearQuery } from './use-championship-query';

/**
 * A squad's results on its squad page (#872, mockup E): the year picked (`?year=`, by default the
 * league's current championship year from the API, #2021) with its championship, cups and contests; then its trophy case, with its contest
 * medals all time, every trophy it has won and its perpetual trophy plates; then its place in each contest the league runs every Season (#1996); then the records it holds; then an All years
 * strip, one line per year it placed in, each opening that year here. On the league's plan
 * (#948): without the trophy shelf its trophy case is the locked note, without past years only
 * the open years show, and without the record book no records.
 */
export function SquadHistorySection({
  leagueCode,
  leagueId,
  squad,
}: {
  leagueCode: string;
  leagueId: string;
  squad: Pick<SquadDto, 'id' | 'name'>;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { pathname } = useLocation();
  const { league, viewer } = useLeagueContext(leagueCode);
  const hasShelf = hasPlanFeature(league, PlanFeature.TROPHY_SHELF);
  const hasPastYears = hasPlanFeature(league, PlanFeature.PAST_YEARS);
  const calendarQuery = useChampionshipCalendarQuery(leagueId);
  const calendar = calendarQuery.data;
  const currentYear = calendar?.currentYear ?? null;
  const asked = parseChampionshipYearParam(searchParams.get('year') ?? undefined);
  // Without past years a closed year is not shown, so a link to one opens the current year.
  const year = asked !== null && (hasPastYears || (calendar !== undefined && !isChampionshipYearClosed(calendar, asked))) ? asked : currentYear;
  const historyQuery = useSquadHistoryQuery(hasShelf ? leagueId : '', squad.id);
  // The year's own read (the section below shares it) says whether it is over; until it answers, the year alone.
  const squadYear = useSquadYearQuery(leagueId, squad.id, year).data;
  const years = year === null ? [] : championshipYearsOffered(
    [year, ...(hasPastYears ? historyQuery.data?.years ?? [] : []).map((row) => row.year)],
    [],
    hasPastYears ? (calendar?.years ?? []).map((row) => row.championshipYear) : openChampionshipYears(calendar),
  );
  const chooseYear = (next: number) => {
    setSearchParams(next === currentYear ? {} : { year: String(next) }, { replace: true });
  };
  const placedYears = hasPastYears ? squadYearsPlaced(historyQuery.data?.years ?? []) : [];
  const plates = platesWonBy(usePerpetualTrophiesQuery(hasShelf ? leagueId : '').data ?? [], squad.id);

  const trophies = historyQuery.data?.trophies ?? [];
  return (
    <section className="space-y-6" data-testid="squad-history">
      {calendarQuery.isError ? (
        <ErrorState body={displayString('page.championships.championshipsLayoutWeCouldnT')} onRetry={() => void calendarQuery.refetch()} testId="squad-history-calendar-error" />
      ) : year === null ? (
        calendar ? null : <LoadingState body={displayString('page.championships.historyLoadingThisTeam')} />
      ) : (
        <SectionCard
          bare
          title={squadYear ? historyYearTitle(squadYear) : String(year)}
          trailing={<YearPicker onChange={chooseYear} openYears={openChampionshipYears(calendar)} testId="squad-history-year" value={year} years={years} />}
        >
          <SquadYearSection key={year} leagueCode={leagueCode} leagueId={leagueId} mySquadId={viewer.mySquadId} squad={squad} year={year} />
        </SectionCard>
      )}

      {!hasShelf ? (
        <PlanLockedNotice feature={PlanFeature.TROPHY_SHELF} isCommissioner={viewer.isCommissioner} leagueCode={leagueCode} />
      ) : historyQuery.isError ? (
        <ErrorState body={displayString('page.championships.historyWeCouldnT')} onRetry={() => void historyQuery.refetch()} testId="squad-history-error" />
      ) : !historyQuery.data ? (
        <LoadingState body={displayString('page.championships.historyLoadingThisTeam2')} />
      ) : (
        <>
          <SectionCard
            help={displayString('page.championships.historyAPodiumFinish')}
            title={displayString('page.championships.historyTrophyCase')}
          >
            <SectionBody>
              {/* The medals count every contest the team placed in, counted toward the Championship or not. */}
              <SectionNote testId="squad-history-medals-scope">{displayString('page.championships.historyAllContests')}</SectionNote>
              <MetricGrid className="sm:grid-cols-4">
                <div data-testid="squad-history-medal-firsts"><MetricTile label={displayString('page.championships.historyContest1sts')} value={historyQuery.data.medals.firsts} /></div>
                <div data-testid="squad-history-medal-seconds"><MetricTile label={displayString('page.championships.historyContest2nds')} value={historyQuery.data.medals.seconds} /></div>
                <div data-testid="squad-history-medal-thirds"><MetricTile label={displayString('page.championships.historyContest3rds')} value={historyQuery.data.medals.thirds} /></div>
                <div data-testid="squad-history-medal-top-tens"><MetricTile label={displayString('page.championships.historyContestTop10s')} value={historyQuery.data.medals.topTens} /></div>
              </MetricGrid>
            </SectionBody>
            {trophies.length || plates.length ? (
              <SectionRows testId="squad-history-trophies">
                {trophies.map((trophy) => (
                  <SectionRow
                    key={`${trophy.kind}-${trophy.cupId ?? 'championship'}-${trophy.year}`}
                    name={(
                      <>
                        <Icon icon={Trophy} inline size={16} tone={isChampionshipTrophy(trophy) ? 'primary' : 'muted'} />
                        {describeSquadTrophy(trophy)}
                      </>
                    )}
                    testId={`squad-history-trophy-${trophy.year}-${trophy.cupId ?? 'championship'}`}
                    to={trophy.cupId === null
                      ? buildLeagueChampionshipsPath(leagueCode, trophy.year)
                      : buildLeaguePointsRacePath(leagueCode, trophy.year, trophy.cupId)}
                  />
                ))}
                <SquadPerpetualPlates plates={plates} />
              </SectionRows>
            ) : (
              <SectionEmpty testId="squad-history-trophies-none">{displayString('page.championships.historyNoTrophiesYet')}</SectionEmpty>
            )}
          </SectionCard>

          <RecurringContestHistory leagueCode={leagueCode} leagueId={leagueId} squadId={squad.id} />

          {hasPlanFeature(league, PlanFeature.RECORD_BOOK) ? <SquadRecords leagueId={leagueId} squadId={squad.id} /> : null}

          {placedYears.length ? (
            <SectionCard title={displayString('page.championships.allYearsAllYears')}>
              <SectionRows testId="squad-history-years">
                {placedYears.map((row) => {
                  const line = describeSquadYearLine(row);
                  return (
                    <SectionRow
                      facts={line.detail}
                      isSelected={row.year === year}
                      key={row.year}
                      name={line.title}
                      testId={`squad-history-year-${row.year}`}
                      to={row.year === currentYear ? pathname : `${pathname}?year=${row.year}`}
                    />
                  );
                })}
              </SectionRows>
            </SectionCard>
          ) : null}
        </>
      )}
    </section>
  );
}
