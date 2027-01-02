import { displayString } from '@poolmaster/contract/display-strings';
import type { DataGridColumns } from '@/features/shared/ui';
import type { SquadDto } from '@/lib/api';

type TeamColumn = DataGridColumns<SquadDto>[number];

/** The team's name, which a list with a page for each name links to `to`. */
export function teamNameColumnOf(to?: (team: SquadDto) => string): TeamColumn {
  return {
    id: 'team',
    header: displayString('page.teams.teamNameName'),
    accessorFn: ({ name }) => name,
    enableColumnFilter: false,
    meta: { type: { kind: 'name', to } },
  };
}

/** Whether the team is active, as its badge. */
export const TEAM_STATUS_COLUMN: TeamColumn = {
  id: 'status',
  header: displayString('page.teams.teamsStatus'),
  accessorFn: ({ status }) => status,
  enableColumnFilter: false,
  enableGlobalFilter: false,
  meta: { type: { kind: 'status', enumName: 'SquadStatus' } },
};

/** The team's owners by name, which a search finds the team by, with `detail`'s line under them. */
export function teamOwnersColumnOf(detail?: (team: SquadDto) => string | null): TeamColumn {
  return {
    id: 'owners',
    header: displayString('page.teams.teamOwnersOwners'),
    accessorFn: ({ members }) => members.map(({ user }) => user.name).join(', ') || displayString('page.teams.manageTeamsNoOwners'),
    enableColumnFilter: false,
    meta: {
      // A phone shows the owners under the team's name, so they never scroll out of sight.
      screen: 'foldsUnderName',
      type: {
        kind: 'text',
        detail: (team) => {
          const text = detail?.(team);
          return text ? { kind: 'text', text } : null;
        },
      },
    },
  };
}
