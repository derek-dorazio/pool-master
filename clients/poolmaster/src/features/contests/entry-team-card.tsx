import { displayString } from '@poolmaster/contract/display-strings';
import { buildLeagueTeamHomePath } from '@/features/leagues/league-routing';
import { PeekCard, QueryState } from '@/features/shared/ui';
import { formatOwnerCount, getActiveOwners } from '@/features/teams/team-directory';
import { useTeamPeekQuery } from '@/features/teams/use-league-squad-query';

/** The team behind an entry and its owners, read by the team's id once the card is on screen. */
export function EntryTeamCard({ leagueCode, leagueId, squadId, testId }: { leagueCode: string; leagueId: string; squadId: string; testId: string }) {
  const teamQuery = useTeamPeekQuery(leagueId, squadId);
  return (
    <QueryState error={displayString('page.contests.peekTeamFailed')} loading={displayString('page.contests.peekTeamLoading')} query={teamQuery} testId={testId}>
      {(team) => {
        const owners = getActiveOwners(team).map((member) => member.user.name);
        return (
          <PeekCard
            facts={[{ label: displayString('page.contests.peekOwner', { count: owners.length }), value: owners.length ? owners.join(', ') : displayString('page.contests.peekNone') }]}
            link={{ label: displayString('page.contests.peekTeamPage'), testId: `${testId}-team-link`, to: buildLeagueTeamHomePath(leagueCode, team.id) }}
            subtitle={displayString('page.contests.peekTeamSubtitle', { owners: formatOwnerCount(team) })}
            testId={`${testId}-card`}
            title={team.name}
          />
        );
      }}
    </QueryState>
  );
}
