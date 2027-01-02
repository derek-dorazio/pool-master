import { useState } from 'react';
import { z } from 'zod';
import { explicitOrderValues, LeaguePlanOrder, PlanFeature } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zPlanConfig } from '@poolmaster/contract/sdk/schemas';
import { FormDialog } from '@/features/shared/ui';
import { withPlanFeature, type PlanSettingsGroup } from './plan-rows';
import { savePlanFeatureWrite, settingsSave } from './settings-write';
import { useSettingsGroupQuery } from './use-settings-groups';

const PLANS = explicitOrderValues(LeaguePlanOrder).map((plan) => ({ value: plan, label: enumLabel('LeaguePlan', plan) }));

/** One feature's form (#1884): the first plan that has it. A link naming no feature opens nothing. */
export function PlanFeatureDialog({ feature, onClose }: { feature: string; onClose: () => void }) {
  const group = useSettingsGroupQuery('PLAN_CONFIG').data;
  const named = Object.values(PlanFeature).find((each) => each === feature);
  return group && named ? <OpenPlanFeatureDialog feature={named} group={group} onClose={onClose} /> : null;
}

function OpenPlanFeatureDialog({ feature, group, onClose }: { feature: PlanFeature; group: PlanSettingsGroup; onClose: () => void }) {
  // The version the form opened with, which its save is checked against.
  const [opened] = useState(group);

  return (
    <FormDialog
      fields={(field) => [field.select('startsAt', {
        label: displayString('page.rootAdmin.plansStartsAt'),
        help: displayString('page.rootAdmin.plansStartsAtInfo'),
        options: PLANS,
      })]}
      onClose={onClose}
      open
      request={({ startsAt }) => settingsSave(opened, withPlanFeature(opened.value, feature, startsAt))}
      schema={z.object({ startsAt: zPlanConfig.shape.features.shape[feature] })}
      testId="root-admin-plan-feature"
      title={enumLabel('PlanFeature', feature)}
      values={{ startsAt: opened.value.features[feature] }}
      write={savePlanFeatureWrite}
    />
  );
}
