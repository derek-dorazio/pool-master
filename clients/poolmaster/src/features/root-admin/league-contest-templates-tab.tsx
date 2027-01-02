import { ContestTypeOrder, formatContestTypeName, type ContestType } from '@poolmaster/contract';
import { displayString, enumLabel, slotLabel } from '@poolmaster/contract/display-strings';
import { ListSection, type DataGridColumns } from '@/features/shared/ui';
import { listContestConfigTemplatesOptions, type ContestConfigTemplateDto, type ContestConfigTemplateListResponse } from '@/lib/api';
import { LeagueContestTemplateDialog } from './league-contest-template-dialog';
import { useLeaguePage } from './league-page-context';
import { ON_OFF_OPTIONS } from './on-off-options';

const COLUMNS: DataGridColumns<ContestConfigTemplateDto> = [
  {
    accessorKey: 'name',
    header: displayString('page.rootAdmin.leagueTemplatesName'),
    meta: { info: displayString('page.rootAdmin.leagueTemplatesNameInfo'), type: { kind: 'name' } },
  },
  {
    accessorKey: 'contestType',
    header: displayString('page.rootAdmin.leagueTemplatesContestType'),
    meta: {
      info: displayString('page.rootAdmin.leagueTemplatesContestTypeInfo'),
      type: { kind: 'enum', order: ContestTypeOrder, label: (value) => formatContestTypeName(value as ContestType) },
    },
  },
  {
    accessorKey: 'isDefault',
    header: displayString('page.rootAdmin.leagueTemplatesDefault'),
    meta: { info: displayString('page.rootAdmin.leagueTemplatesDefaultInfo'), type: { kind: 'boolean' } },
  },
  {
    accessorKey: 'active',
    id: 'status',
    header: displayString('page.rootAdmin.leagueTemplatesStatus'),
    meta: { info: displayString('page.rootAdmin.leagueTemplatesStatusInfo'), type: { kind: 'enum', values: ON_OFF_OPTIONS } },
  },
  {
    accessorKey: 'description',
    header: displayString('page.rootAdmin.leagueTemplatesDescription'),
    meta: { info: displayString('page.rootAdmin.leagueTemplatesDescriptionInfo'), type: { kind: 'text' } },
  },
  {
    id: 'coverage',
    accessorFn: ({ coverageMode }) => enumLabel('TemplateCoverageMode', coverageMode),
    header: displayString('page.rootAdmin.leagueTemplatesCoverage'),
    meta: { info: displayString('page.rootAdmin.leagueTemplatesCoverageInfo'), type: { kind: 'text' } },
  },
  {
    id: 'slots',
    accessorFn: ({ slots }) => slots.map(slotLabel).join(', '),
    header: displayString('page.rootAdmin.leagueTemplatesSlots'),
    meta: { info: displayString('page.rootAdmin.leagueTemplatesSlotsInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'templateKey',
    header: displayString('page.rootAdmin.leagueTemplatesKey'),
    meta: { info: displayString('page.rootAdmin.leagueTemplatesKeyInfo'), type: { kind: 'text' } },
  },
];

/**
 * The League page's Contest templates tab (#1866): the league's templates, seeded by migration,
 * in the API's order; a row opens the form that switches one on or off or makes it the default.
 */
export function LeagueContestTemplatesTab() {
  const { sportLeague } = useLeaguePage();
  return (
    <ListSection
      columns={COLUMNS}
      empty={displayString('page.rootAdmin.leagueTemplatesNone')}
      failed={displayString('page.rootAdmin.leagueTemplatesFailed')}
      loading={displayString('page.rootAdmin.leagueTemplatesLoading')}
      read={{
        ...listContestConfigTemplatesOptions({ query: { sportLeagueId: sportLeague.id } }),
        select: ({ templates }: ContestConfigTemplateListResponse) => templates,
      }}
      row={{ dialog: (templateId, close) => <LeagueContestTemplateDialog key={templateId} onClose={close} sportLeagueId={sportLeague.id} templateId={templateId} /> }}
      rowNoun="page.shared.gridRowTemplate"
      testId="root-admin-league-contest-templates"
      title={displayString('page.rootAdmin.leagueTemplatesTitle')}
      urlKey="templates"
    />
  );
}
