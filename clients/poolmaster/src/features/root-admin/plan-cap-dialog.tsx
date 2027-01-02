import { useState } from 'react';
import { explicitOrderValues, LeaguePlanOrder, PlanCap } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zPlanConfig } from '@poolmaster/contract/sdk/schemas';
import { FormDialog } from '@/features/shared/ui';
import { withPlanCap } from './plan-rows';
import { savePlanCapWrite, settingsSave } from './settings-write';
import { useSettingsGroupQuery } from './use-settings-groups';
import type { PlanSettingsGroup } from './plan-rows';

/** One cap's form (#1884): its limit on each plan, a blank box being Unlimited. A link naming no cap opens nothing. */
export function PlanCapDialog({ cap, onClose }: { cap: string; onClose: () => void }) {
  const group = useSettingsGroupQuery('PLAN_CONFIG').data;
  const named = Object.values(PlanCap).find((each) => each === cap);
  return group && named ? <OpenPlanCapDialog cap={named} group={group} onClose={onClose} /> : null;
}

function OpenPlanCapDialog({ cap, group, onClose }: { cap: PlanCap; group: PlanSettingsGroup; onClose: () => void }) {
  // The version the form opened with, which its save is checked against.
  const [opened] = useState(group);
  const limits = opened.value.caps[cap];

  return (
    <FormDialog
      description={displayString('page.rootAdmin.plansCapBlank')}
      fields={(field) => explicitOrderValues(LeaguePlanOrder).map((plan) => field.number(plan, { label: enumLabel('LeaguePlan', plan) }))}
      onClose={onClose}
      open
      request={(next) => settingsSave(opened, withPlanCap(opened.value, cap, next))}
      schema={zPlanConfig.shape.caps.shape[cap]}
      testId="root-admin-plan-cap"
      title={enumLabel('PlanCap', cap)}
      values={{
        FREE: limits.FREE ?? '',
        PRO: limits.PRO ?? '',
        PREMIUM: limits.PREMIUM ?? '',
        PLATINUM: limits.PLATINUM ?? '',
      }}
      write={savePlanCapWrite}
    />
  );
}
