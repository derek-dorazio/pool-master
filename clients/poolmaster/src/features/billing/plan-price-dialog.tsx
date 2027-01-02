import { type LeaguePlan, LeaguePlanOrder, explicitOrderValues } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zPlanPrice } from '@poolmaster/contract/sdk/schemas';
import { savePlanPriceWrite, settingsSave } from '@/features/root-admin/settings-write';
import { settingsGroupRead } from '@/features/root-admin/use-settings-groups';
import { FormDialog } from '@/features/shared/ui';
import { withPlanPrice } from './plan-price-rows';

/** One plan's subscription form (#1886): its yearly and monthly price. A link naming no plan opens nothing. */
export function PlanPriceDialog({ onClose, rowId }: { onClose: () => void; rowId: string }) {
  const named = explicitOrderValues(LeaguePlanOrder).find((each) => each === rowId);
  return named ? <OpenPlanPriceDialog onClose={onClose} plan={named} /> : null;
}

function OpenPlanPriceDialog({ onClose, plan }: { onClose: () => void; plan: LeaguePlan }) {
  return (
    <FormDialog
      fields={(field) => [
        field.money('yearlyCents', { label: displayString('page.billing.planPriceYearly') }),
        field.money('monthlyCents', { label: displayString('page.billing.planPriceMonthly') }),
      ]}
      onClose={onClose}
      open
      reads={settingsGroupRead('BILLING_CONFIG')}
      request={(next, group) => settingsSave(group, withPlanPrice(group.value, plan, next))}
      schema={zPlanPrice}
      testId="root-admin-plan-price"
      title={enumLabel('LeaguePlan', plan)}
      values={(group) => ({ yearlyCents: group.value.planPrices[plan].yearlyCents, monthlyCents: group.value.planPrices[plan].monthlyCents })}
      write={savePlanPriceWrite}
    />
  );
}
