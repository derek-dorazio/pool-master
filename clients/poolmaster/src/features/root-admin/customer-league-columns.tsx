import { createColumnHelper } from '@tanstack/react-table';
import { Text } from '@/features/shared/ui';
import { LeaguePlanOrder, type LeaguePlan } from '@poolmaster/shared/domain';
import { enumLabel } from '@poolmaster/shared/display-strings';
import type { CustomerLeagueDto } from '@/lib/api';

const columnHelper = createColumnHelper<CustomerLeagueDto>();

/** A league's active commissioners' names as one line, in the API's order, or a note that it has none. */
export function commissionerNames(league: Pick<CustomerLeagueDto, 'commissioners'>): string {
  if (league.commissioners.length === 0) return 'No active commissioner';
  return league.commissioners.map((commissioner) => commissioner.name).join(', ');
}

/** The Customers › Leagues grid's columns (#1883), each explained behind its (i). */
export const customerLeagueColumns = [
  columnHelper.accessor('name', {
    header: 'League',
    meta: { info: 'The league\'s name.', type: { kind: 'text' } },
    cell: ({ getValue }) => <Text tone="primary" variant="strong">{getValue()}</Text>,
  }),
  columnHelper.accessor('leagueCode', {
    header: 'Code',
    meta: { info: 'The league\'s short code, used in its web address.', type: { kind: 'text' } },
  }),
  columnHelper.accessor('plan', {
    header: 'Plan',
    meta: {
      info: 'The plan the league is on, which decides its features and caps.',
      type: { kind: 'enum', order: LeaguePlanOrder, label: (plan) => enumLabel('LeaguePlan', plan as LeaguePlan) },
    },
    cell: ({ getValue }) => enumLabel('LeaguePlan', getValue()),
  }),
  columnHelper.accessor(commissionerNames, {
    id: 'commissioners',
    header: 'Commissioners',
    meta: { info: 'The league\'s active commissioners. Every commissioner has the same powers.', type: { kind: 'text' } },
  }),
  columnHelper.accessor('memberCount', {
    header: 'Members',
    meta: { info: 'Active members of the league.', type: { kind: 'number' } },
  }),
  columnHelper.accessor('activeContestCount', {
    header: 'Active contests',
    meta: { info: 'Open and live contests. Contests still being set up are not counted.', type: { kind: 'number' } },
  }),
  columnHelper.accessor('previewEndsAt', {
    header: 'Premium preview ends',
    meta: {
      info: 'When the league\'s free Premium preview ends. Blank once it has ended.',
      type: { kind: 'date', direction: 'future' },
    },
  }),
];
