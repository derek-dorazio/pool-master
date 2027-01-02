import { ContestStatusOrder } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { actionOf, ListSection, type DataGridColumns } from '@/features/shared/ui';
import { listEventContestsOptions, type ListEventContestsResponse, type SportEventContestDto } from '@/lib/api';
import { useEventPage } from './event-page-context';
import { buildCustomerLeaguePath } from './manage-navigation';

const COLUMNS: DataGridColumns<SportEventContestDto> = [
  {
    accessorKey: 'name',
    header: displayString('page.rootAdmin.eventContestsName'),
    meta: { info: displayString('page.rootAdmin.eventContestsNameInfo'), pinned: 'start', type: { kind: 'name' } },
  },
  {
    accessorKey: 'leagueName',
    header: displayString('page.rootAdmin.eventContestsLeague'),
    meta: { info: displayString('page.rootAdmin.eventContestsLeagueInfo'), type: { kind: 'enum' } },
  },
  {
    id: 'contestTemplate',
    accessorFn: ({ contestTemplateName }) => contestTemplateName ?? displayString('page.rootAdmin.eventContestsNoTemplate'),
    header: displayString('page.rootAdmin.eventContestsTemplate'),
    meta: { info: displayString('page.rootAdmin.eventContestsTemplateInfo'), type: { kind: 'enum' } },
  },
  {
    accessorKey: 'status',
    header: displayString('page.rootAdmin.eventContestsStatus'),
    meta: { info: displayString('page.rootAdmin.eventContestsStatusInfo'), type: { kind: 'status', enumName: 'ContestStatus', order: ContestStatusOrder } },
  },
  {
    accessorKey: 'entryCount',
    header: displayString('page.rootAdmin.eventContestsEntries'),
    meta: { info: displayString('page.rootAdmin.eventContestsEntriesInfo'), type: { kind: 'number' } },
  },
  {
    accessorKey: 'createdAt',
    header: displayString('page.rootAdmin.eventContestsCreated'),
    meta: { info: displayString('page.rootAdmin.eventContestsCreatedInfo'), type: { kind: 'date', direction: 'past' } },
  },
];

/**
 * The Event page's Contests view (#1890): every customer contest on the event, across every
 * league. A row opens the contest; its menu opens the league that runs it, in Customers.
 */
export function EventContestsTab() {
  const { event } = useEventPage();
  return (
    <ListSection
      columns={COLUMNS}
      empty={displayString('page.rootAdmin.eventContestsNone')}
      failed={displayString('page.rootAdmin.eventContestsFailed')}
      loading={displayString('page.rootAdmin.eventContestsLoading')}
      read={{
        ...listEventContestsOptions({ path: { eventId: event.id } }),
        select: ({ contests }: ListEventContestsResponse) => contests,
      }}
      row={{ to: ({ id, leagueCode }) => buildLeagueContestPath(leagueCode, id) }}
      rowActions={({ id, leagueId }) => [actionOf.goes({
        label: displayString('page.rootAdmin.eventContestsOpenLeague'),
        to: buildCustomerLeaguePath(leagueId),
        testId: `root-admin-event-contest-${id}-league`,
      })]}
      rowName={({ name }) => name}
      rowNoun="page.shared.gridRowContest"
      testId="root-admin-event-contests"
      title={displayString('page.rootAdmin.eventContestsTitle')}
      urlKey="contests"
    />
  );
}
