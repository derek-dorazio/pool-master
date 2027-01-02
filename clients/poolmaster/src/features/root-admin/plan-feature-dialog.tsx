import { z } from 'zod';
import { explicitOrderValues, LeaguePlanOrder, PlanFeature } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zPlanConfig } from '@poolmaster/contract/sdk/schemas';
import { FormDialog } from '@/features/shared/ui';
import { withPlanFeature } from './plan-rows';
import { savePlanFeatureWrite, settingsSave } from './settings-write';
import { settingsGroupRead } from './use-settings-groups';

const PLANS = explicitOrderValues(LeaguePlanOrder).map((plan) => ({ value: plan, label: enumLabel('LeaguePlan', plan) }));

/** One feature's form (#1884): the first plan that has it. A link naming no feature opens nothing. */
export function PlanFeatureDialog({ feature, onClose }: { feature: string; onClose: () => void }) {
  const named = Object.values(PlanFeature).find((each) => each === feature);
  return named ? <OpenPlanFeatureDialog feature={named} onClose={onClose} /> : null;
}

function OpenPlanFeatureDialog({ feature, onClose }: { feature: PlanFeature; onClose: () => void }) {
  return (
    <FormDialog
      fields={(field) => [field.select('startsAt', {
        label: displayString('page.rootAdmin.plansStartsAt'),
        help: displayString('page.rootAdmin.plansStartsAtInfo'),
        options: PLANS,
      })]}
      onClose={onClose}
      open
      reads={settingsGroupRead('PLAN_CONFIG')}
      request={({ startsAt }, group) => settingsSave(group, withPlanFeature(group.value, feature, startsAt))}
      schema={z.object({ startsAt: zPlanConfig.shape.features.shape[feature] })}
      testId="root-admin-plan-feature"
      title={enumLabel('PlanFeature', feature)}
      values={(group) => ({ startsAt: group.value.features[feature] })}
      write={savePlanFeatureWrite}
    />
  );
}
