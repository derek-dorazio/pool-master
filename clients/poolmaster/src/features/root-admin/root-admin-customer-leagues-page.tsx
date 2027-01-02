import { useState } from 'react';
import { LeaguePlanOrder, type LeaguePlan } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { buildLeaguePath } from '@/features/leagues/league-routing';
import { actionOf, HelpTip, ListPage, type DataGridColumns } from '@/features/shared/ui';
import { listCustomerLeaguesOptions, type CustomerLeagueDto, type ListCustomerLeaguesResponse } from '@/lib/api';
import { CustomerLeagueDialog } from './customer-league-dialog';
import { ExtendPreviewsDialog } from './extend-previews-dialog';

const customerLeagues = {
  ...listCustomerLeaguesOptions(),
  select: ({ leagues }: ListCustomerLeaguesResponse) => leagues,
};

/** A league's active commissioners in the API's order, or that it has none. */
function commissionersOf({ commissioners }: CustomerLeagueDto): string {
  return commissioners.map(({ name }) => name).join(', ') || displayString('page.rootAdmin.customerLeaguesNoCommissioner');
}

const COLUMNS: DataGridColumns<CustomerLeagueDto> = [
  {
    accessorKey: 'name',
    header: displayString('page.rootAdmin.customerLeaguesName'),
    meta: { info: displayString('page.rootAdmin.customerLeaguesNameInfo'), type: { kind: 'name' } },
  },
  {
    accessorKey: 'leagueCode',
    header: displayString('page.rootAdmin.customerLeaguesCode'),
    meta: { info: displayString('page.rootAdmin.customerLeaguesCodeInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'plan',
    header: displayString('page.rootAdmin.customerLeaguesPlan'),
    meta: {
      info: displayString('page.rootAdmin.customerLeaguesPlanInfo'),
      type: { kind: 'enum', order: LeaguePlanOrder, label: (plan) => enumLabel('LeaguePlan', plan as LeaguePlan) },
    },
  },
  {
    id: 'commissioners',
    accessorFn: commissionersOf,
    header: displayString('page.rootAdmin.customerLeaguesCommissioners'),
    meta: { info: displayString('page.rootAdmin.customerLeaguesCommissionersInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'memberCount',
    header: displayString('page.rootAdmin.customerLeaguesMembers'),
    meta: { info: displayString('page.rootAdmin.customerLeaguesMembersInfo'), type: { kind: 'number' } },
  },
  {
    accessorKey: 'activeContestCount',
    header: displayString('page.rootAdmin.customerLeaguesContests'),
    meta: { info: displayString('page.rootAdmin.customerLeaguesContestsInfo'), type: { kind: 'number' } },
  },
  {
    accessorKey: 'giftEndsAt',
    header: displayString('page.rootAdmin.customerLeaguesPreviewEnds'),
    meta: { info: displayString('page.rootAdmin.customerLeaguesPreviewEndsInfo'), type: { kind: 'date', direction: 'future' } },
  },
];

/**
 * Manage › Customers › Leagues: every league on the platform in one list. A row opens the form that
 * changes its plan or its preview's end, named in the link (`buildCustomerLeaguePath`); its "⋯" opens
 * the league itself. Root admin, desktop only.
 */
export function RootAdminCustomerLeaguesPage() {
  const [isExtending, setIsExtending] = useState(false);
  return (
    <>
      <ListPage
        columns={COLUMNS}
        empty={displayString('page.rootAdmin.customerLeaguesNone')}
        failed={displayString('page.rootAdmin.customerLeaguesFailed')}
        header={{
          title: displayString('page.rootAdmin.customerLeaguesTitle'),
          titleAside: (
            <HelpTip label={displayString('page.rootAdmin.customerLeaguesHelpLabel')} testId="root-admin-customer-leagues-help">
              {displayString('page.rootAdmin.customerLeaguesHelp')}
            </HelpTip>
          ),
          actions: [actionOf.opens({
            label: displayString('page.rootAdmin.extendPreviews'),
            opens: () => setIsExtending(true),
            testId: 'root-admin-extend-previews-open',
          })],
        }}
        loading={displayString('page.rootAdmin.customerLeaguesLoading')}
        read={customerLeagues}
        row={{ dialog: (leagueId, close) => <CustomerLeagueDialog key={leagueId} leagueId={leagueId} onClose={close} /> }}
        rowActions={(league) => [actionOf.goes({
          label: displayString('page.rootAdmin.customerLeaguesOpenLeague'),
          to: buildLeaguePath(league.leagueCode),
          testId: `root-admin-customer-leagues-open-${league.id}`,
        })]}
        rowName={(league) => league.name}
        rowNoun="page.shared.gridRowLeague"
        testId="root-admin-customer-leagues"
        urlKey="leagues"
      />
      <ExtendPreviewsDialog onClose={() => setIsExtending(false)} open={isExtending} />
    </>
  );
}
