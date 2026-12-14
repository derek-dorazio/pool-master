import { displayString } from '@poolmaster/shared/display-strings';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { DateDisplay, DetailEditModal, FormField, HelpTip, Select, showToast } from '@/features/shared/ui';
import { SettingsSaveError } from '@/features/root-admin/settings-save-error';
import { useSettingsGroupDialog } from '@/features/root-admin/use-settings-group-dialog';
import { useSettingsGroupForm } from '@/features/root-admin/use-settings-group-form';
import type { BillingSettingsGroup } from './billing-settings-group';

const PaymentsFormSchema = z.object({ payments: z.enum(['on', 'off']) });
type PaymentsForm = z.infer<typeof PaymentsFormSchema>;

/**
 * The Pricing page's ⚙ Payments (#1886): whether payments are on and who last changed the payments
 * settings, with Close and Edit; Edit switches payments on or off and saves the whole settings
 * with only that changed, against the version it read (rules/ux-rules.md §12 item 14); when
 * someone else saved first it offers to load theirs.
 */
export function PaymentsDialog({ group, onClose }: { group: BillingSettingsGroup; onClose: () => void }) {
  const testId = 'root-admin-payments-dialog';
  const toForm = (value: BillingSettingsGroup['value']): PaymentsForm => ({ payments: value.paymentsEnabled ? 'on' : 'off' });
  const settings = useSettingsGroupForm<BillingSettingsGroup, PaymentsForm>({
    group,
    resolver: zodResolver(PaymentsFormSchema),
    subject: displayString('page.billing.paymentsPaymentsSettings'),
    toForm,
    toValue: (values) => ({ ...group.value, paymentsEnabled: values.payments === 'on' }),
  });
  const { conflicted, form, loadLatest, saveMutation } = settings;
  const { mode, modalProps } = useSettingsGroupDialog({
    group,
    onClose,
    onSaved: (saved) => showToast({ title: saved.value.paymentsEnabled ? displayString('page.billing.paymentsPaymentsAreOn') : displayString('page.billing.paymentsPaymentsAreOff'), tone: 'success' }),
    settings,
    testId,
    toForm,
  });

  return (
    <DetailEditModal
      editLabel={displayString('page.billing.paymentsTurnOnOrOff')}
      {...modalProps}
      facts={[
        { id: 'payments', label: displayString('page.billing.paymentHistoryPayments'), value: group.value.paymentsEnabled ? 'On' : 'Off', testId: `${testId}-payments` },
        {
          id: 'last-changed',
          label: displayString('page.billing.paymentsLastChangedBy'),
          value: group.updatedAt === null
            ? displayString('page.billing.paymentsNeverChanged')
            : <>{displayString('page.billing.paymentsUpdatedByOn', { name: group.updatedBy?.name ?? displayString('page.billing.paymentsAnUnknownAdmin') })} <DateDisplay timeStyle={null} value={group.updatedAt} /></>,
          testId: `${testId}-last-changed`,
        },
      ]}
      title={(
        <span className="inline-flex items-center gap-2">
          {mode === 'view' ? displayString('page.billing.paymentHistoryPayments') : displayString('page.billing.paymentsPaymentsEdit')}
          <HelpTip label={displayString('page.billing.paymentsAboutPayments')} testId={`${testId}-help`}>
            {displayString('page.billing.paymentsOffCommissionersExpand')}
          </HelpTip>
        </span>
      )}
    >
      <div className="grid gap-4">
        <FormField label={displayString('page.billing.paymentHistoryPayments')}>
          <Select data-testid={`${testId}-payments-input`} {...form.register('payments')}>
            <option value="off">{displayString('page.billing.paymentsOff')}</option>
            <option value="on">{displayString('page.billing.paymentsOn')}</option>
          </Select>
        </FormField>
        <SettingsSaveError
          conflicted={conflicted}
          error={saveMutation.error}
          fallback={displayString('page.billing.paymentsWeCouldNot')}
          loadLabel={displayString('page.billing.paymentsLoadTheLatest')}
          onLoadLatest={loadLatest}
          testId={`${testId}-error`}
        />
      </div>
    </DetailEditModal>
  );
}
