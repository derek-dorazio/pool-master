import { LeaguePlanOrder, type LeaguePlan } from '@poolmaster/shared/domain';
import { createColumnHelper } from '@tanstack/react-table';
import { enumLabel, displayString } from '@poolmaster/shared/display-strings';
import { formatMoneyCents } from '@/features/shared/ui';
import { describeEntriesIncluded, type PlanPriceRow } from './plan-price-rows';

const columnHelper = createColumnHelper<PlanPriceRow>();

/** The Plan prices grid's columns (#1886), each explained behind its (i). */
export function planPriceColumns(locale: string) {
  return [
    columnHelper.accessor('plan', {
      header: displayString('page.billing.planPriceColumnsPlan'),
      meta: {
        info: displayString('page.billing.planPriceColumnsTheLeaguePlan'),
        type: { kind: 'enum', order: LeaguePlanOrder, label: (plan) => enumLabel('LeaguePlan', plan as LeaguePlan) },
      },
      cell: ({ row }) => row.original.label,
    }),
    columnHelper.accessor('yearlyCents', {
      header: displayString('page.billing.planPriceColumnsYearly'),
      meta: { info: displayString('page.billing.planPriceColumnsWhatAYear'), type: { kind: 'number' } },
      cell: ({ getValue }) => formatMoneyCents(getValue(), locale),
    }),
    columnHelper.accessor('monthlyCents', {
      header: displayString('page.billing.planPriceColumnsMonthly'),
      meta: { info: displayString('page.billing.planPriceColumnsWhatAMonth'), type: { kind: 'number' } },
      cell: ({ getValue }) => formatMoneyCents(getValue(), locale),
    }),
    columnHelper.accessor('entriesIncluded', {
      header: displayString('page.billing.planPriceColumnsEntriesIncluded'),
      meta: { info: displayString('page.billing.planPriceColumnsEntriesPerContest'), type: { kind: 'number' } },
      cell: ({ getValue }) => describeEntriesIncluded(getValue(), locale),
    }),
    columnHelper.accessor('expansions', {
      header: displayString('page.billing.planPriceColumnsExpansions'),
      meta: {
        info: displayString('page.billing.planPriceColumnsTheSizesA'),
        type: { kind: 'text' },
      },
    }),
  ];
}
