import { explicitOrderValues, LeaguePlanOrder, type LeaguePlan } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { formatPlanLimit } from '@/features/plans/plan-labels';
import { settingsGroupOf, settingsGroupRead, useSettingsGroupQuery } from '@/features/root-admin/use-settings-groups';
import {
  formatMoneyCents,
  ListSection,
  QueryState,
  useDisplayPreferences,
  type DataGridColumns,
} from '@/features/shared/ui';
import type { PlanConfig } from '@/lib/api';
import { ExpansionBandsSection } from './expansion-bands-section';
import { PlanPriceDialog } from './plan-price-dialog';
import { planPriceRows, type PlanPriceRow } from './plan-price-rows';

/** The Plan prices list's columns (#1886), each explained behind its (i). */
function planPriceColumns(locale: string): DataGridColumns<PlanPriceRow> {
  return [
    {
      accessorKey: 'plan',
      header: displayString('page.billing.planPriceColumnsPlan'),
      meta: {
        info: displayString('page.billing.planPriceColumnsTheLeaguePlan'),
        type: { kind: 'enum', order: LeaguePlanOrder, label: (plan) => enumLabel('LeaguePlan', plan as LeaguePlan) },
      },
    },
    {
      accessorKey: 'yearlyCents',
      header: displayString('page.billing.planPriceColumnsYearly'),
      meta: {
        info: displayString('page.billing.planPriceColumnsWhatAYear'),
        type: { kind: 'figure', text: (row) => formatMoneyCents(row.yearlyCents, locale) },
      },
    },
    {
      accessorKey: 'monthlyCents',
      header: displayString('page.billing.planPriceColumnsMonthly'),
      meta: {
        info: displayString('page.billing.planPriceColumnsWhatAMonth'),
        type: { kind: 'figure', text: (row) => formatMoneyCents(row.monthlyCents, locale) },
      },
    },
    {
      id: 'entriesIncluded',
      accessorFn: (row) => row.entriesIncluded ?? Number.POSITIVE_INFINITY,
      header: displayString('page.billing.planPriceColumnsEntriesIncluded'),
      meta: {
        info: displayString('page.billing.planPriceColumnsEntriesPerContest'),
        type: { kind: 'figure', text: (row) => formatPlanLimit(row.entriesIncluded, locale) },
      },
    },
  ];
}

/**
 * The Pricing page's prices (#1886): one list of the plans' yearly and monthly prices and the
 * entries each includes (from the Plans page), a row opening the plan's form, then each plan's
 * expansion bands.
 */
export function PlanPricesSections() {
  // The entries a plan includes are the plans settings group's.
  const plansQuery = useSettingsGroupQuery('PLAN_CONFIG');
  return (
    <>
      <QueryState
        error={displayString('page.billing.planPricesWeCouldNot2')}
        loading={displayString('page.billing.planPricesLoadingPlans')}
        query={plansQuery}
        size="tile"
        testId="root-admin-plan-prices-plans-state"
      >
        {(plans) => <PlanPricesList plans={plans.value} />}
      </QueryState>
      {explicitOrderValues(LeaguePlanOrder).map((plan) => <ExpansionBandsSection key={plan} plan={plan} />)}
    </>
  );
}

function PlanPricesList({ plans }: { plans: PlanConfig }) {
  const { locale } = useDisplayPreferences();
  return (
    <ListSection
      columns={planPriceColumns(locale)}
      empty={displayString('page.billing.planPricesNoPlans')}
      failed={displayString('page.billing.planPricesWeCouldNot')}
      read={{
        ...settingsGroupRead('BILLING_CONFIG'),
        select: (answer) => planPriceRows(settingsGroupOf(answer, 'BILLING_CONFIG').value, plans),
      }}
      row={{ dialog: (plan, close) => <PlanPriceDialog key={plan} onClose={close} rowId={plan} /> }}
      rowId={(row) => row.plan}
      rowNoun="page.shared.gridRowPrice"
      testId="root-admin-plan-prices"
      title={displayString('page.billing.planPricesPlanPrices')}
      urlKey="planPrices"
    />
  );
}
