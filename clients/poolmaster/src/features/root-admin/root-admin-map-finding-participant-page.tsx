import { useNavigate, useParams } from 'react-router';
import { ProviderSyncFindingAction } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { actionOf, EmptyState, ListSection, Page, type DataGridColumns, type FactByKind } from '@/features/shared/ui';
import {
  getProviderSyncFindingOptions,
  listSportLeagueParticipantsOptions,
  type GetProviderSyncFindingResponse,
  type ListSportLeagueParticipantsResponse,
  type ProviderSyncFindingDto,
} from '@/lib/api';
import { syncFindingSubject } from './sync-finding-labels';
import { mapFindingParticipantWrite } from './sync-finding-writes';

type RosterParticipant = ListSportLeagueParticipantsResponse['participants'][number];

const ROSTER_COLUMNS: DataGridColumns<RosterParticipant> = [
  {
    accessorKey: 'name',
    header: displayString('page.rootAdmin.mapParticipantName'),
    meta: { info: displayString('page.rootAdmin.mapParticipantNameInfo'), type: { kind: 'name' } },
  },
  {
    accessorKey: 'nationality',
    header: displayString('page.rootAdmin.leagueParticipantsCountry'),
    meta: { info: displayString('page.rootAdmin.leagueParticipantsCountryInfo'), type: { kind: 'enum' } },
  },
];

/** What the feed sent and where: its spelling stays in view while the list is searched. */
function findingFacts(finding: ProviderSyncFindingDto): FactByKind[] {
  const sent = syncFindingSubject(finding) ?? '';
  return [
    {
      kind: 'text',
      text: finding.provider === null
        ? sent
        : displayString('page.rootAdmin.mapParticipantSent', { provider: finding.provider.name, sent }),
    },
    { kind: 'text', text: finding.sportLeague.name },
  ];
}

/** Whether the API still offers Map participant on the finding. */
const canMap = ({ actions }: ProviderSyncFindingDto) => actions.includes(ProviderSyncFindingAction.MAP_PARTICIPANT);

/**
 * /manage/findings/:findingId/map-participant (#1999): an unmapped participant finding's fix, opened
 * from its row. The finding's sport league's participants are the list, as a participant belongs to
 * one sport league (#1853); a row's "⋯" maps the feed's id to it, which resolves the finding. A
 * finding that no longer offers it says so in the list's place. Root admin, desktop only.
 */
export function RootAdminMapFindingParticipantPage() {
  const { findingId = '' } = useParams<{ findingId: string }>();
  const findings = { label: displayString('page.pageNames.manageFindings'), to: pathTo('manageFindings') };

  return (
    <Page
      failed={displayString('page.rootAdmin.mapParticipantFindingFailed')}
      header={(finding) => ({
        title: displayString('page.pageNames.manageMapFindingParticipant'),
        facts: findingFacts(finding),
        // How to do it, only while there is something to map.
        description: canMap(finding) ? displayString('page.rootAdmin.mapParticipantHow') : undefined,
      })}
      reads={{
        ...getProviderSyncFindingOptions({ path: { findingId } }),
        select: (answer: GetProviderSyncFindingResponse) => answer.finding,
      }}
      testId="root-admin-map-finding-participant-page"
      wayBack={{ back: findings }}
    >
      {(finding) => (canMap(finding)
        ? <RosterSection finding={finding} />
        : <EmptyState body={displayString('page.rootAdmin.mapParticipantNothing')} testId="root-admin-map-finding-participant-nothing" />)}
    </Page>
  );
}

function RosterSection({ finding }: { finding: ProviderSyncFindingDto }) {
  const navigate = useNavigate();
  return (
    <ListSection
      columns={ROSTER_COLUMNS}
      empty={displayString('page.rootAdmin.leagueParticipantsNone')}
      failed={displayString('page.rootAdmin.leagueParticipantsFailed')}
      loading={displayString('page.rootAdmin.leagueParticipantsLoading')}
      read={{
        ...listSportLeagueParticipantsOptions({ path: { sportLeagueId: finding.sportLeague.id } }),
        select: ({ participants }: ListSportLeagueParticipantsResponse) => participants,
      }}
      rowActions={(participant) => [
        actionOf.runs({
          label: displayString('page.rootAdmin.mapParticipantToThis'),
          action: {
            write: mapFindingParticipantWrite,
            request: { path: { findingId: finding.id }, body: { participantId: participant.id } },
            shown: { participantName: participant.name, sent: syncFindingSubject(finding) ?? enumLabel('ProviderSyncFindingKind', finding.kind) },
            then: () => void navigate(pathTo('manageFindings')),
          },
          testId: `root-admin-map-finding-participant-map-${participant.id}`,
        }),
      ]}
      rowName={(participant) => participant.name}
      rowNoun="page.shared.gridRowParticipant"
      search={displayString('page.rootAdmin.mapParticipantFind')}
      testId="root-admin-map-finding-participant-roster"
      title={displayString('page.rootAdmin.leagueParticipantsTitle')}
      urlKey="participants"
    />
  );
}
