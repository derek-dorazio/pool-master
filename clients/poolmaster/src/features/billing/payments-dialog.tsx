import { z } from 'zod';
import { displayString } from '@poolmaster/contract/display-strings';
import { zBillingConfig } from '@poolmaster/contract/sdk/schemas';
import { savePaymentsWrite, settingsSave } from '@/features/root-admin/settings-write';
import { settingsGroupRead } from '@/features/root-admin/use-settings-groups';
import { FormDialog } from '@/features/shared/ui';

const paymentsSchema = z.object({ paymentsEnabled: zBillingConfig.shape.paymentsEnabled });

/** The Pricing page's Payments (#1886): whether payments are on, saved with the rest of the settings unchanged. */
export function PaymentsDialog({ onClose }: { onClose: () => void }) {
  return (
    <FormDialog
      description={displayString('page.billing.paymentsOffCommissionersExpand')}
      fields={(field) => [field.yesNo('paymentsEnabled', { label: displayString('page.billing.paymentsTake') })]}
      onClose={onClose}
      open
      reads={settingsGroupRead('BILLING_CONFIG')}
      request={({ paymentsEnabled }, group) => settingsSave(group, { ...group.value, paymentsEnabled })}
      schema={paymentsSchema}
      testId="root-admin-payments"
      title={displayString('page.billing.paymentHistoryPayments')}
      values={(group) => ({ paymentsEnabled: group.value.paymentsEnabled })}
      write={savePaymentsWrite}
    />
  );
}
