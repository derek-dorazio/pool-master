import { useState } from 'react';
import { type LeaguePlan, LeaguePlanOrder, explicitOrderValues } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zPlanPrice } from '@poolmaster/contract/sdk/schemas';
import { savePlanPriceWrite, settingsSave } from '@/features/root-admin/settings-write';
import { useSettingsGroupQuery } from '@/features/root-admin/use-settings-groups';
import { FormDialog } from '@/features/shared/ui';
import type { BillingSettingsGroup } from './billing-settings-group';
import { withPlanPrice } from './plan-price-rows';

/** One plan's subscription form (#1886): its yearly and monthly price. A link naming no plan opens nothing. */
export function PlanPriceDialog({ onClose, rowId }: { onClose: () => void; rowId: string }) {
  const group = useSettingsGroupQuery('BILLING_CONFIG').data;
  const named = explicitOrderValues(LeaguePlanOrder).find((each) => each === rowId);
  return group && named ? <OpenPlanPriceDialog group={group} onClose={onClose} plan={named} /> : null;
}

function OpenPlanPriceDialog({ group, onClose, plan }: { group: BillingSettingsGroup; onClose: () => void; plan: LeaguePlan }) {
  // The version the form opened with, which its save is checked against.
  const [opened] = useState(group);
  const price = opened.value.planPrices[plan];

  return (
    <FormDialog
      fields={(field) => [
        field.money('yearlyCents', { label: displayString('page.billing.planPriceYearly') }),
        field.money('monthlyCents', { label: displayString('page.billing.planPriceMonthly') }),
      ]}
      onClose={onClose}
      open
      request={(next) => settingsSave(opened, withPlanPrice(opened.value, plan, next))}
      schema={zPlanPrice}
      testId="root-admin-plan-price"
      title={enumLabel('LeaguePlan', plan)}
      values={{ yearlyCents: price.yearlyCents, monthlyCents: price.monthlyCents }}
      write={savePlanPriceWrite}
    />
  );
}
