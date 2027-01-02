import { useState } from 'react';
import { displayString } from '@poolmaster/contract/display-strings';
import { PaymentsDialog } from '@/features/billing/payments-dialog';
import { PlanPricesSections } from '@/features/billing/plan-prices-section';
import { actionOf, HelpTip, Page } from '@/features/shared/ui';
import { lastSavedFact } from './settings-write';
import { useSettingsGroupQuery } from './use-settings-groups';

/**
 * Manage › Settings › Pricing (#1886): what each plan costs a year and a month and what expanding
 * a contest costs on it, all saved as the payments settings group (BILLING_CONFIG); Payments
 * switches payments on or off. Root admin, desktop only.
 */
export function RootAdminPricingPage() {
  const billing = useSettingsGroupQuery('BILLING_CONFIG').data;
  const [isPaymentsOpen, setIsPaymentsOpen] = useState(false);

  return (
    <Page
      header={{
        title: displayString('page.billing.pricingTitle'),
        titleAside: (
          <HelpTip label={displayString('page.billing.pricingHelpLabel')} testId="root-admin-pricing-help">
            {displayString('page.billing.pricingHelp')}
          </HelpTip>
        ),
        facts: billing
          ? [
              { kind: 'text', text: displayString(billing.value.paymentsEnabled ? 'page.billing.paymentsPaymentsAreOn' : 'page.billing.paymentsPaymentsAreOff') },
              lastSavedFact(billing),
            ]
          : undefined,
        actions: billing
          ? [actionOf.opens({ label: displayString('page.billing.paymentHistoryPayments'), opens: () => setIsPaymentsOpen(true), testId: 'root-admin-pricing-payments' })]
          : undefined,
      }}
      testId="root-admin-pricing-page"
    >
      <PlanPricesSections />
      {isPaymentsOpen && billing ? <PaymentsDialog group={billing} onClose={() => setIsPaymentsOpen(false)} /> : null}
    </Page>
  );
}
