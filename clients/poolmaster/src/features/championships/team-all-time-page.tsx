import { displayString } from '@poolmaster/contract/display-strings';
import { useParams } from 'react-router';
import type { LeagueDto, SquadAllTimeHistoryDto } from '@/lib/api';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { leagueContextQueryOptions, useLeagueContext } from '@/features/leagues/use-league-context';
import { PlanLockedNotice } from '@/features/plans/components';
import { Page, QueryState, Stack } from '@/features/shared/ui';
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
  const { viewer } = useLeagueContext(leagueCode);
  return (
    <Page
      header={() => ({ title: displayString('page.championships.teamHistoryAllTime') })}
      loading={displayString('page.championships.allYearsLoadingLeagueHistory')}
      reads={leagueContextQueryOptions(leagueCode)}
      testId="team-all-time-page"
      wayBack={{ back: { label: displayString('page.leagues.contextGuardBackToWelcome'), to: pathTo('welcome') } }}
    >
      {({ league }) => <TeamAllTime league={league} leagueCode={leagueCode} managesLeague={viewer.managesLeague} teamId={teamId} />}
    </Page>
  );
}

type TeamAllTimeProps = { league: LeagueDto; leagueCode: string; managesLeague: boolean; teamId: string };

/** The team's sections over one read of its history: they stand or fail together, under the team picker. */
function TeamAllTime({ teamId, ...page }: TeamAllTimeProps) {
  const { league, leagueCode } = page;
  const currentYear = useCurrentChampionshipYear(league.id);
  const historyQuery = useSquadAllTimeHistoryQuery(league.id, teamId);
  return (
    <TeamHistorySection leagueCode={leagueCode} leagueId={league.id} teamId={teamId} teamName={historyQuery.data?.squadName} view="allTime" year={currentYear}>
      <QueryState
        error={displayString('page.championships.historyWeCouldnT')}
        loading={displayString('page.championships.historyLoadingThisTeam2')}
        query={historyQuery}
        size="tile"
        testId="team-history"
      >
        {(history) => <TeamAllTimeSections {...page} history={history} />}
      </QueryState>
    </TeamHistorySection>
  );
}

function TeamAllTimeSections({ history, league, leagueCode, managesLeague }: Omit<TeamAllTimeProps, 'teamId'> & { history: SquadAllTimeHistoryDto }) {
  const { records, recurringContests, trophyCase, years } = history;
  return (
    <Stack>
      {trophyCase.lockedBy === null
        ? <TeamAllTimeTrophyCaseSection leagueCode={leagueCode} trophyCase={trophyCase} />
        : <PlanLockedNotice league={league} feature={trophyCase.lockedBy} leagueCode={leagueCode} managesLeague={managesLeague} title={displayString('page.championships.historyTrophyCase')} />}

      {recurringContests.lockedBy === null
        ? <RecurringContestHistory leagueCode={leagueCode} sportLeagues={recurringContests.sportLeagues} />
        : <PlanLockedNotice league={league} feature={recurringContests.lockedBy} leagueCode={leagueCode} managesLeague={managesLeague} title={displayString('page.championships.recurringTitle')} />}

      {records.lockedBy === null
        ? <TeamAllTimeRecordsSection held={records.held} />
        : <PlanLockedNotice league={league} feature={records.lockedBy} leagueCode={leagueCode} managesLeague={managesLeague} title={displayString('page.championships.recordBookRecords')} />}

      {years.lockedBy === null
        ? <TeamAllTimeYearsSection leagueCode={leagueCode} squadId={history.squadId} years={years.placed} />
        : <PlanLockedNotice league={league} feature={years.lockedBy} leagueCode={leagueCode} managesLeague={managesLeague} title={displayString('page.championships.allYearsAllYears')} />}
    </Stack>
  );
}
