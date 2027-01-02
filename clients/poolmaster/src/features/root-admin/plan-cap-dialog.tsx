import { explicitOrderValues, LeaguePlanOrder, PlanCap } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zPlanConfig } from '@poolmaster/contract/sdk/schemas';
import { FormDialog } from '@/features/shared/ui';
import { withPlanCap } from './plan-rows';
import { savePlanCapWrite, settingsSave } from './settings-write';
import { settingsGroupRead } from './use-settings-groups';

/** One cap's form (#1884): its limit on each plan, a blank box being Unlimited. A link naming no cap opens nothing. */
export function PlanCapDialog({ cap, onClose }: { cap: string; onClose: () => void }) {
  const named = Object.values(PlanCap).find((each) => each === cap);
  return named ? <OpenPlanCapDialog cap={named} onClose={onClose} /> : null;
}

function OpenPlanCapDialog({ cap, onClose }: { cap: PlanCap; onClose: () => void }) {
  return (
    <FormDialog
      description={displayString('page.rootAdmin.plansCapBlank')}
      fields={(field) => explicitOrderValues(LeaguePlanOrder).map((plan) => field.number(plan, { label: enumLabel('LeaguePlan', plan) }))}
      onClose={onClose}
      open
      reads={settingsGroupRead('PLAN_CONFIG')}
      request={(next, group) => settingsSave(group, withPlanCap(group.value, cap, next))}
      schema={zPlanConfig.shape.caps.shape[cap]}
      testId="root-admin-plan-cap"
      title={enumLabel('PlanCap', cap)}
      values={({ value: { caps: { [cap]: limits } } }) => ({
        FREE: limits.FREE ?? '',
        PRO: limits.PRO ?? '',
        PREMIUM: limits.PREMIUM ?? '',
        PLATINUM: limits.PLATINUM ?? '',
      })}
      write={savePlanCapWrite}
    />
  );
}
