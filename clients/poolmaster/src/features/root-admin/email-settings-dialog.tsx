import { useState } from 'react';
import { DateDisplay, DetailEditModal, type Fact } from '@/features/shared/ui';
import { EmailSettingsFields } from './email-settings-fields';
import { emailSettingsFormValues, useEmailSettingsForm, type EmailSettingsGroup } from './use-email-settings-form';
import { summarizeEmail } from './root-admin-settings-utils';

const TEST_ID = 'root-admin-email-settings-dialog';

/**
 * The ⚙ Email settings dialog (#1872), on the shared `DetailEditModal`: the settings every system
 * email obeys and who last changed them; Edit turns it into the settings' form with Cancel and Save.
 */
export function EmailSettingsDialog({ group, onClose }: { group: EmailSettingsGroup; onClose: () => void }) {
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const settings = useEmailSettingsForm(group);

  const cancelEdit = () => {
    settings.saveMutation.reset();
    setMode('view');
  };
  const dismiss = mode === 'edit' ? cancelEdit : onClose;
  const facts: Fact[] = [
    ...summarizeEmail(group.value).map((item) => ({ ...item, testId: `${TEST_ID}-${item.id}` })),
    {
      id: 'last-changed',
      label: 'Last changed by',
      testId: `${TEST_ID}-last-changed`,
      value: group.updatedAt
        ? <>{group.updatedBy?.name ?? 'An unknown admin'} on <DateDisplay value={group.updatedAt} /></>
        : 'Never changed: using the defaults',
    },
  ];

  return (
    <DetailEditModal
      editLabel="Change sending settings"
      facts={facts}
      isPending={settings.saveMutation.isPending}
      mode={mode}
      onCancel={dismiss}
      onCancelEdit={cancelEdit}
      onEdit={() => {
        settings.saveMutation.reset();
        settings.form.reset(emailSettingsFormValues(group));
        setMode('edit');
      }}
      // Opened from outside, so the one change the dialog reports is a close.
      onOpenChange={dismiss}
      onSave={() => void settings.form.handleSubmit((values) => settings.saveMutation.mutate(values, { onSuccess: () => setMode('view') }))()}
      open
      pendingLabel="Saving..."
      saveLabel="Save"
      saveTestId="root-admin-email-settings-save"
      testId={TEST_ID}
      title={mode === 'edit' ? 'Email settings · Edit' : 'Email settings'}
    >
      <EmailSettingsFields settings={settings} />
    </DetailEditModal>
  );
}
