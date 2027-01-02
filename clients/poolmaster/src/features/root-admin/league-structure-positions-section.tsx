import { displayString } from '@poolmaster/contract/display-strings';
import { ListSection, type DataGridColumns } from '@/features/shared/ui';
import { listSportLeaguePositionsOptions, type ListSportLeaguePositionsResponse, type SportLeaguePositionDto } from '@/lib/api';
import { providerCodeText } from './league-structure-rows';

const COLUMNS: DataGridColumns<SportLeaguePositionDto> = [
  {
    accessorKey: 'code',
    header: displayString('page.rootAdmin.leaguePositionsPosition'),
    meta: { info: displayString('page.rootAdmin.leaguePositionsPositionInfo'), type: { kind: 'name' } },
  },
  {
    accessorKey: 'isFieldEligible',
    header: displayString('page.rootAdmin.leaguePositionsInFields'),
    meta: { info: displayString('page.rootAdmin.leaguePositionsInFieldsInfo'), type: { kind: 'boolean' } },
  },
  {
    id: 'providerCodes',
    accessorFn: ({ providerCodes }) => providerCodes.map(providerCodeText).join(', '),
    header: displayString('page.rootAdmin.leagueProviderCodes'),
    meta: { info: displayString('page.rootAdmin.leaguePositionsCodesInfo'), type: { kind: 'text' } },
  },
];

/** The Definitions tab's Positions section (#2001): the league's playing positions by display order, set by migration, so a row opens nothing. */
export function LeagueStructurePositionsSection({ sportLeagueId }: { sportLeagueId: string }) {
  return (
    <ListSection
      columns={COLUMNS}
      empty={displayString('page.rootAdmin.leaguePositionsNone')}
      failed={displayString('page.rootAdmin.leaguePositionsFailed')}
      loading={displayString('page.rootAdmin.leaguePositionsLoading')}
      read={{
        ...listSportLeaguePositionsOptions({ path: { sportLeagueId } }),
        select: ({ positions }: ListSportLeaguePositionsResponse) => positions,
      }}
      rowNoun="page.shared.gridRowPosition"
      testId="root-admin-league-structure-positions"
      title={displayString('page.rootAdmin.leaguePositionsTitle')}
      urlKey="positions"
    />
  );
}
