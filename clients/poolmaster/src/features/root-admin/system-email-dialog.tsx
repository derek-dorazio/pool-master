import { useState } from 'react';
import { z } from 'zod';
import { EmailTemplateStatus, type EmailTemplateKey } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { FormDialog } from '@/features/shared/ui';
import type { EmailConfig, SystemEmailDto } from '@/lib/api';
import { saveEmailStatusWrite, settingsSave } from './settings-write';
import { SystemEmailPreviewDialog } from './system-email-preview-dialog';
import type { EmailSettingsGroup } from './use-email-settings-form';
import { useSettingsGroupQuery } from './use-settings-groups';
import { useSystemEmailsQuery } from './use-system-emails';

type SwitchableKey = keyof EmailConfig['templates'];

/** Whether the email has its own switch in the email settings; account emails and the test email have none. */
function isSwitchable(templateKey: EmailTemplateKey, templates: EmailConfig['templates']): templateKey is SwitchableKey {
  return Object.hasOwn(templates, templateKey);
}

const statusSchema = z.object({ on: z.boolean() });

/**
 * What a row of the system emails opens (#1872): the form that turns the email on or off. An email
 * that is always on has nothing to change, so its row opens its latest send instead. A link naming
 * no email opens nothing.
 */
export function SystemEmailDialog({ templateKey, onClose }: { templateKey: string; onClose: () => void }) {
  // poolmaster-allow-list-lookup: one row per system email, a couple of dozen
  const email = useSystemEmailsQuery().data?.find((each) => each.templateKey === templateKey);
  const group = useSettingsGroupQuery('EMAIL_CONFIG').data;
  if (!email || !group) return null;
  const key = email.templateKey;
  return isSwitchable(key, group.value.templates) && email.status !== EmailTemplateStatus.ALWAYS_ON
    ? <StatusDialog email={email} group={group} onClose={onClose} switchKey={key} />
    : <SystemEmailPreviewDialog email={email} onClose={onClose} />;
}

function StatusDialog({ email, group, onClose, switchKey }: { email: SystemEmailDto; group: EmailSettingsGroup; onClose: () => void; switchKey: SwitchableKey }) {
  // The version the form opened with, which its save is checked against.
  const [opened] = useState(group);
  return (
    <FormDialog
      description={opened.value.enabled ? undefined : displayString('page.rootAdmin.emailOffNote')}
      fields={(field) => [field.yesNo('on', { label: displayString('page.rootAdmin.emailSendThis') })]}
      onClose={onClose}
      open
      request={({ on }) => settingsSave(opened, { ...opened.value, templates: { ...opened.value.templates, [switchKey]: on } })}
      schema={statusSchema}
      testId="root-admin-system-email"
      title={enumLabel('EmailTemplateKey', email.templateKey)}
      values={{ on: opened.value.templates[switchKey] }}
      write={saveEmailStatusWrite}
    />
  );
}
