import { displayString } from '@poolmaster/contract/display-strings';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { FilterPicker, SectionCard } from '@/features/shared/ui';
import { useLeagueSquadNamesQuery } from '@/features/teams/use-league-squads-query';

/**
 * What a team's two history pages share (#4122): the team's name, the picker of the league's
 * teams, and the switch between its two views, one championship year and All time, each at its own
 * address. Picking a team opens the same view of it.
 */
export function TeamHistorySection({
  children,
  leagueCode,
  leagueId,
  teamId,
  teamName,
  view,
  year,
}: {
  children: ReactNode;
  leagueCode: string;
  leagueId: string;
  teamId: string;
  /** The team's name, once the page's own read has answered; the page's name until then. */
  teamName: string | undefined;
  view: 'year' | 'allTime';
  /** The year shown, or on All time the league's current one, which the year view opens; null when it has none. */
  year: number | null;
}) {
  const navigate = useNavigate();
  const teams = useLeagueSquadNamesQuery(leagueId).data ?? [];
  const listed = new Set(teams.map((team) => team.id));
  const name = teamName ?? displayString('page.championships.teamHistoryTitle');
  const pathOf = (squadId: string) => (view === 'year' && year !== null
    ? pathTo('teamYear', { leagueCode, year, teamId: squadId })
    : pathTo('teamAllTime', { leagueCode, teamId: squadId }));

  return (
    <SectionCard
      bare
      testId="team-history"
      title={name}
      titleTestId="team-history-name"
      trailing={(
        <FilterPicker
          label={displayString('page.championships.teamHistoryTeam')}
          onChange={(squadId) => void navigate(pathOf(squadId))}
          options={[
            ...teams.map((team) => ({ label: team.name, value: team.id })),
            // A team the list leaves out still shows as the one picked.
            ...(listed.has(teamId) ? [] : [{ hidden: true, label: name, value: teamId }]),
          ]}
          testId="team-history-picker"
          value={teamId}
        />
      )}
      // A league with no championship year has one view, so no switch.
      views={year === null ? undefined : {
        label: displayString('page.championships.teamHistoryViews'),
        links: [
          { isChosen: view === 'year', label: String(year), testId: 'team-history-view-year', to: pathTo('teamYear', { leagueCode, year, teamId }) },
          { isChosen: view === 'allTime', label: displayString('page.championships.teamHistoryAllTime'), testId: 'team-history-view-all-time', to: pathTo('teamAllTime', { leagueCode, teamId }) },
        ],
      }}
    >
      {children}
    </SectionCard>
  );
}
