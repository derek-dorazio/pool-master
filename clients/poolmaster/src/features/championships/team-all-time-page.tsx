import { displayString } from '@poolmaster/contract/display-strings';
import { useParams } from 'react-router';
import type { LeagueDto, SquadAllTimeHistoryDto } from '@/lib/api';
import { useLeagueContextGuard } from '@/features/leagues/league-context-guard';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { PlanLockedNotice } from '@/features/plans/components';
import { ErrorState, LoadingState } from '@/features/shared/ui';
import { ChampionshipsHeader } from './championships-header';
import { RecurringContestHistory } from './recurring-contest-history';
import { TeamAllTimeRecordsSection } from './team-all-time-records-section';
import { TeamAllTimeTrophyCaseSection } from './team-all-time-trophy-case-section';
import { TeamAllTimeYearsSection } from './team-all-time-years-section';
import { TeamHistorySection } from './team-history-section';
import { useCurrentChampionshipYear, useSquadAllTimeHistoryQuery } from './use-championship-query';

/**
 * One team's history over every year (#4122), any team of the league, beside All years: its trophy
 * case with its contest medals, every trophy and perpetual plate; its place in each contest the
 * league runs every Season (#1996); the records it holds; and a line per year it placed in, each
 * opening that year's page. A part the league lacks shows its note, as the API says of each.
 */
export function TeamAllTimePage() {
  const { leagueCode = '', teamId = '' } = useParams<{ leagueCode: string; teamId: string }>();
  const { league, query: leagueQuery, viewer } = useLeagueContext(leagueCode);
  const leagueId = league?.id ?? '';
  const currentYear = useCurrentChampionshipYear(leagueId);
  const historyQuery = useSquadAllTimeHistoryQuery(leagueId, teamId);
  const leagueContext = useLeagueContextGuard(leagueQuery, { loadingBody: displayString('page.championships.allYearsLoadingLeagueHistory') });
  if (leagueContext.state === 'blocked') {
    return leagueContext.element;
  }

  return (
    <section className="space-y-6" data-testid="team-all-time-page">
      <ChampionshipsHeader title={displayString('page.championships.teamHistoryAllTime')} />
      <TeamHistorySection leagueCode={leagueCode} leagueId={leagueId} teamId={teamId} teamName={historyQuery.data?.squadName} view="allTime" year={currentYear}>
        {historyQuery.isError ? (
          <ErrorState body={displayString('page.championships.historyWeCouldnT')} onRetry={() => void historyQuery.refetch()} testId="team-history-error" />
        ) : !historyQuery.data ? (
          <LoadingState body={displayString('page.championships.historyLoadingThisTeam2')} />
        ) : (
          <TeamAllTime history={historyQuery.data} league={league} leagueCode={leagueCode} managesLeague={viewer.managesLeague} />
        )}
      </TeamHistorySection>
    </section>
  );
}

function TeamAllTime({ history, league, leagueCode, managesLeague }: { history: SquadAllTimeHistoryDto; league: LeagueDto | undefined; leagueCode: string; managesLeague: boolean }) {
  const { records, recurringContests, trophyCase, years } = history;
  return (
    <div className="space-y-4">
      {trophyCase.lockedBy === null
        ? <TeamAllTimeTrophyCaseSection leagueCode={leagueCode} trophyCase={trophyCase} />
        : <PlanLockedNotice league={league} feature={trophyCase.lockedBy} leagueCode={leagueCode} managesLeague={managesLeague} title={displayString('page.championships.historyTrophyCase')} />}

      {recurringContests.lockedBy === null
        ? <RecurringContestHistory leagueCode={leagueCode} sportLeagues={recurringContests.sportLeagues} />
        : <PlanLockedNotice league={league} feature={recurringContests.lockedBy} leagueCode={leagueCode} managesLeague={managesLeague} title={displayString('page.championships.recurringTitle')} />}

      {records.lockedBy === null ? (
        <TeamAllTimeRecordsSection held={records.held} />
      ) : (
        <PlanLockedNotice league={league} feature={records.lockedBy} leagueCode={leagueCode} managesLeague={managesLeague} title={displayString('page.championships.recordBookRecords')} />
      )}

      {years.lockedBy === null ? (
        <TeamAllTimeYearsSection leagueCode={leagueCode} squadId={history.squadId} years={years.placed} />
      ) : (
        <PlanLockedNotice league={league} feature={years.lockedBy} leagueCode={leagueCode} managesLeague={managesLeague} title={displayString('page.championships.allYearsAllYears')} />
      )}
    </div>
  );
}
