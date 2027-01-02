import { useState } from 'react';
import { z } from 'zod';
import { displayString } from '@poolmaster/contract/display-strings';
import { zBillingConfig } from '@poolmaster/contract/sdk/schemas';
import { savePaymentsWrite, settingsSave } from '@/features/root-admin/settings-write';
import { FormDialog } from '@/features/shared/ui';
import type { BillingSettingsGroup } from './billing-settings-group';

const paymentsSchema = z.object({ paymentsEnabled: zBillingConfig.shape.paymentsEnabled });

/** The Pricing page's Payments (#1886): whether payments are on, saved with the rest of the settings unchanged. */
export function PaymentsDialog({ group, onClose }: { group: BillingSettingsGroup; onClose: () => void }) {
  // The version the form opened with, which its save is checked against.
  const [opened] = useState(group);

  return (
    <FormDialog
      description={displayString('page.billing.paymentsOffCommissionersExpand')}
      fields={(field) => [field.yesNo('paymentsEnabled', { label: displayString('page.billing.paymentsTake') })]}
      onClose={onClose}
      open
      request={({ paymentsEnabled }) => settingsSave(opened, { ...opened.value, paymentsEnabled })}
      schema={paymentsSchema}
      testId="root-admin-payments"
      title={displayString('page.billing.paymentHistoryPayments')}
      values={{ paymentsEnabled: opened.value.paymentsEnabled }}
      write={savePaymentsWrite}
    />
  );
}
