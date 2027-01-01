import { displayString } from '@poolmaster/contract/display-strings';
import { useParams, useSearchParams } from 'react-router';
import type { SquadYearHistoryDto } from '@/lib/api';
import { PlanLockedNotice } from '@/features/plans/components';
import { ErrorState, LoadingState } from '@/features/shared/ui';
import { TeamHistorySection } from './team-history-section';
import { TeamYearChampionshipSection } from './team-year-championship-section';
import { TeamYearContestsSection } from './team-year-contests-section';
import { TeamYearCupsSection } from './team-year-cups-section';
import { useChampionshipsRoute } from './use-championships-route';
import { useSquadYearHistoryQuery } from './use-championship-query';

/**
 * One team's championship year (#4122), any team of the league: its championship place, medal
 * counts and finish matrix row, its place in each cup on show, and its contests, each opening its
 * final leaderboard. A count of the matrix row (`?place=`) narrows the contests to that place.
 * A part the league lacks shows its note, as the API says of each.
 */
export function TeamYearPage() {
  const { leagueCode, leagueId, year } = useChampionshipsRoute();
  const { teamId = '' } = useParams<{ teamId: string }>();
  const historyQuery = useSquadYearHistoryQuery(leagueId, teamId, year);

  return (
    <TeamHistorySection leagueCode={leagueCode} leagueId={leagueId} teamId={teamId} teamName={historyQuery.data?.squadName} view="year" year={year}>
      {historyQuery.isError ? (
        <ErrorState body={displayString('page.championships.yearWeCouldnT')} onRetry={() => void historyQuery.refetch()} testId="team-year-error" />
      ) : !historyQuery.data ? (
        <LoadingState body={displayString('page.championships.historyLoadingThisTeam')} />
      ) : (
        <TeamYear history={historyQuery.data} />
      )}
    </TeamHistorySection>
  );
}

function TeamYear({ history }: { history: SquadYearHistoryDto }) {
  const { league, leagueCode, viewer } = useChampionshipsRoute();
  const [searchParams, setSearchParams] = useSearchParams();
  const { cups, squadId } = history;
  const championship = history.championship.place;
  // The API sends one count per place of the finish matrix.
  const places = championship?.standing.finishes.length ?? 0;
  const asked = Number(searchParams.get('place'));
  const place = Number.isInteger(asked) && asked >= 1 && asked <= places ? asked : null;
  const setPlace = (next: number | null) => setSearchParams(next === null ? {} : { place: String(next) }, { replace: true });

  return (
    <div className="space-y-4" data-testid="team-year">
      {history.championship.lockedBy !== null ? (
        <PlanLockedNotice league={league} feature={history.championship.lockedBy} leagueCode={leagueCode} managesLeague={viewer.managesLeague} />
      ) : (
        <TeamYearChampionshipSection championship={championship} onPlace={setPlace} place={place} squadId={squadId} />
      )}

      {cups.lockedBy !== null ? (
        <PlanLockedNotice league={league} feature={cups.lockedBy} leagueCode={leagueCode} managesLeague={viewer.managesLeague} />
      ) : (
        <TeamYearCupsSection cups={cups.places} squadId={squadId} />
      )}

      <TeamYearContestsSection history={history} onPlace={setPlace} place={place} />
    </div>
  );
}
