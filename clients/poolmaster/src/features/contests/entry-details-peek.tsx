import { displayString } from '@poolmaster/contract/display-strings';
import { useQueryClient } from '@tanstack/react-query';
import { buildLeagueTeamHomePath } from '@/features/leagues/league-routing';
import { DetailsPeek, PeekCard, QueryState } from '@/features/shared/ui';
import { formatOwnerCount, getActiveOwners } from '@/features/teams/team-directory';
import { teamPeekQueryOptions, useTeamPeekQuery } from '@/features/teams/use-league-squad-query';

/**
 * The (i) after an entry's name (#1564): rows name an entry alone, and this peek says whose it
 * is, the team's name and its owners. The team is read when the peek first opens (a mouse
 * starts the read as it arrives), once per team, and not before.
 */
export function EntryDetailsPeek({
  className,
  entryName,
  leagueCode,
  leagueId,
  squadId,
  testId,
}: {
  className?: string;
  entryName: string;
  leagueCode: string;
  leagueId: string;
  squadId: string;
  testId: string;
}) {
  const queryClient = useQueryClient();
  return (
    <DetailsPeek
      className={className}
      label={displayString('page.contests.peekAbout', { entry: entryName })}
      onHoverStart={() => {
        // A failed read shows in the card when it opens; starting it early needs no handler.
        queryClient.query(teamPeekQueryOptions(leagueId, squadId)).catch(() => undefined);
      }}
      testId={testId}
    >
      <EntryTeamCard leagueCode={leagueCode} leagueId={leagueId} squadId={squadId} testId={testId} />
    </DetailsPeek>
  );
}

function EntryTeamCard({ leagueCode, leagueId, squadId, testId }: { leagueCode: string; leagueId: string; squadId: string; testId: string }) {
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
