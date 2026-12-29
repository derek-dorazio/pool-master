import { displayString } from '@poolmaster/contract/display-strings';
import { buildLeagueTeamAllTimePath } from '@/features/leagues/league-routing';
import { SectionCard, SectionRow, SectionRows } from '@/features/shared/ui';

/** A team page's one way to the team's trophies, cups and past years, which live under Championships (#4122). */
export function TeamHistoryLink({ leagueCode, teamId }: { leagueCode: string; teamId: string }) {
  return (
    <SectionCard title={displayString('page.teams.teamHistorySection')}>
      <SectionRows>
        <SectionRow
          name={displayString('page.teams.teamHistoryLink')}
          testId="team-history-link"
          to={buildLeagueTeamAllTimePath(leagueCode, teamId)}
        />
      </SectionRows>
    </SectionCard>
  );
}
