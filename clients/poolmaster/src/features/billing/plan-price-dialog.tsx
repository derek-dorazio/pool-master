import { useState } from 'react';
import { z } from 'zod';
import { type LeaguePlan, LeaguePlanOrder, explicitOrderValues } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zPlanPrice } from '@poolmaster/contract/sdk/schemas';
import { savePlanPriceWrite, settingsSave } from '@/features/root-admin/settings-write';
import { useSettingsGroupQuery } from '@/features/root-admin/use-settings-groups';
import { FormDialog } from '@/features/shared/ui';
import type { BillingSettingsGroup } from './billing-settings-group';
import { dollarsOf, toDollars } from './dollars';
import { withPlanPrice } from './plan-price-rows';

const planPriceSchema = z.object({
  yearly: dollarsOf(zPlanPrice.shape.yearlyCents),
  monthly: dollarsOf(zPlanPrice.shape.monthlyCents),
});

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
        field.number('yearly', { label: displayString('page.billing.planPriceYearly') }),
        field.number('monthly', { label: displayString('page.billing.planPriceMonthly') }),
      ]}
      onClose={onClose}
      open
      request={(next) => settingsSave(opened, withPlanPrice(opened.value, plan, next))}
      schema={planPriceSchema}
      testId="root-admin-plan-price"
      title={enumLabel('LeaguePlan', plan)}
      values={{ yearly: toDollars(price.yearlyCents), monthly: toDollars(price.monthlyCents) }}
      write={savePlanPriceWrite}
    />
  );
}
