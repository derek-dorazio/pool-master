import { explicitOrderValues, LeaguePlanOrder, PlanFeatureGroupOrder, type LeaguePlan, type PlanFeatureGroup } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { formatPlanLimit } from '@/features/plans/plan-labels';
import { useLeaguePlansQuery } from '@/features/plans/use-league-plans-query';
import {
  HelpTip,
  ListSection,
  Page,
  QueryState,
  useDisplayPreferences,
  type DataGridColumns,
} from '@/features/shared/ui';
import type { PlanFeatureGroupDto } from '@/lib/api';
import { PlanCapDialog } from './plan-cap-dialog';
import { PlanFeatureDialog } from './plan-feature-dialog';
import { planCapRows, planFeatureRows, type PlanCapGridRow, type PlanFeatureGridRow } from './plan-rows';
import { lastSavedFact } from './settings-write';
import { settingsGroupOf, settingsGroupRead, useSettingsGroupQuery } from './use-settings-groups';

const FEATURE_COLUMNS: DataGridColumns<PlanFeatureGridRow> = [
  {
    accessorKey: 'name',
    header: displayString('page.rootAdmin.plansFeature'),
    meta: { info: displayString('page.rootAdmin.plansFeatureInfo'), type: { kind: 'name' } },
  },
  {
    accessorKey: 'group',
    header: displayString('page.rootAdmin.plansFeatureGroup'),
    meta: {
      info: displayString('page.rootAdmin.plansFeatureGroupInfo'),
      type: { kind: 'enum', order: PlanFeatureGroupOrder, label: (group) => enumLabel('PlanFeatureGroup', group as PlanFeatureGroup) },
    },
  },
  {
    accessorKey: 'startsAt',
    header: displayString('page.rootAdmin.plansStartsAt'),
    meta: {
      info: displayString('page.rootAdmin.plansStartsAtInfo'),
      type: { kind: 'enum', order: LeaguePlanOrder, label: (plan) => enumLabel('LeaguePlan', plan as LeaguePlan) },
    },
  },
];

/** The cap, then its limit on each plan. Unlimited sorts and filters as the largest limit. */
function capColumns(locale: string): DataGridColumns<PlanCapGridRow> {
  return [
    {
      accessorKey: 'name',
      header: displayString('page.rootAdmin.plansCap'),
      meta: { info: displayString('page.rootAdmin.plansCapInfo'), type: { kind: 'name' } },
    },
    ...explicitOrderValues(LeaguePlanOrder).map((plan) => ({
      id: plan,
      accessorFn: (row: PlanCapGridRow) => row.limits[plan] ?? Number.POSITIVE_INFINITY,
      header: enumLabel('LeaguePlan', plan),
      meta: {
        info: displayString('page.rootAdmin.plansCapLimitInfo', { plan: enumLabel('LeaguePlan', plan) }),
        type: { kind: 'figure' as const, text: (row: PlanCapGridRow) => formatPlanLimit(row.limits[plan], locale) },
      },
    })),
  ];
}

/**
 * Manage › Settings › Plans (#1884): what each league plan allows, as two lists whose rows open a
 * form. Plans are one PLAN_CONFIG settings record, so each form saves the whole record with only
 * its row changed. Plan names and order stay in code. Root admin, desktop only.
 */
export function RootAdminPlansPage() {
  const group = useSettingsGroupQuery('PLAN_CONFIG').data;
  // Which group each feature is in is the API's (#2107), read with the plan list.
  const plansQuery = useLeaguePlansQuery();

  return (
    <Page
      header={{
        title: displayString('page.rootAdmin.plansTitle'),
        titleAside: (
          <HelpTip label={displayString('page.rootAdmin.plansHelpLabel')} testId="root-admin-plans-help">
            {displayString('page.rootAdmin.plansHelp')}
          </HelpTip>
        ),
        facts: group ? [lastSavedFact(group)] : undefined,
      }}
      testId="root-admin-plans-page"
    >
      <CapsSection />
      <QueryState
        error={displayString('page.rootAdmin.plansFeaturesFailed')}
        loading={displayString('page.rootAdmin.plansFeaturesLoading')}
        query={plansQuery}
        size="tile"
        testId="root-admin-plans-features-state"
      >
        {(plans) => <FeaturesSection featureGroups={plans.featureGroups} />}
      </QueryState>
    </Page>
  );
}

function CapsSection() {
  const { locale } = useDisplayPreferences();
  return (
    <ListSection
      columns={capColumns(locale)}
      empty={displayString('page.rootAdmin.plansNoCaps')}
      failed={displayString('page.rootAdmin.plansFailed')}
      help={displayString('page.rootAdmin.plansCapsHelp')}
      read={{
        ...settingsGroupRead('PLAN_CONFIG'),
        select: (answer) => planCapRows(settingsGroupOf(answer, 'PLAN_CONFIG').value),
      }}
      row={{ dialog: (cap, close) => <PlanCapDialog cap={cap} key={cap} onClose={close} /> }}
      rowId={(row) => row.cap}
      rowNoun="page.shared.gridRowCap"
      testId="root-admin-plans-caps"
      title={displayString('page.rootAdmin.plansCaps')}
      urlKey="caps"
    />
  );
}

function FeaturesSection({ featureGroups }: { featureGroups: readonly PlanFeatureGroupDto[] }) {
  return (
    <ListSection
      columns={FEATURE_COLUMNS}
      empty={displayString('page.rootAdmin.plansNoFeatures')}
      failed={displayString('page.rootAdmin.plansFailed')}
      help={displayString('page.rootAdmin.plansFeaturesHelp')}
      read={{
        ...settingsGroupRead('PLAN_CONFIG'),
        select: (answer) => planFeatureRows(settingsGroupOf(answer, 'PLAN_CONFIG').value, featureGroups),
      }}
      row={{ dialog: (feature, close) => <PlanFeatureDialog feature={feature} key={feature} onClose={close} /> }}
      rowId={(row) => row.feature}
      rowNoun="page.shared.gridRowFeature"
      testId="root-admin-plans-features"
      title={displayString('page.rootAdmin.plansFeatures')}
      urlKey="features"
    />
  );
}
