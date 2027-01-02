import { useState } from 'react';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { useAuth } from '@/features/auth/auth-context';
import { actionOf, HelpTip, ListPage, type ActionData, type FactByKind } from '@/features/shared/ui';
import type { SystemEmailDto } from '@/lib/api';
import { EmailSettingsDialog } from './email-settings-dialog';
import { lastSavedFact } from './settings-write';
import { SYSTEM_EMAIL_COLUMNS } from './system-email-columns';
import { SystemEmailDialog } from './system-email-dialog';
import { SystemEmailPreviewDialog } from './system-email-preview-dialog';
import type { EmailSettingsGroup } from './use-email-settings-form';
import { useSettingsGroupQuery } from './use-settings-groups';
import { checkDeliveryWrite, sendLatestToMeWrite, systemEmails } from './use-system-emails';

/** What the header says of the settings every email obeys: that none is sent, and who last changed them. */
function settingsFacts(group: EmailSettingsGroup): FactByKind[] {
  const off: FactByKind[] = group.value.enabled ? [] : [{ kind: 'text', text: displayString('page.rootAdmin.emailOff') }];
  return [...off, lastSavedFact(group)];
}

/**
 * Manage › Settings › Notifications (#1872): every system email in one list, each opening its
 * on/off form, its "⋯" previewing its latest send or sending the admin a copy. The header holds
 * what every email obeys. Root admin, desktop only.
 */
export function RootAdminNotificationsPage() {
  const group = useSettingsGroupQuery('EMAIL_CONFIG').data;
  const { user } = useAuth();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [previewed, setPreviewed] = useState<SystemEmailDto | null>(null);

  const actions: ActionData[] = [
    ...(group ? [actionOf.opens({
      label: displayString('page.rootAdmin.emailSettings'),
      opens: () => setSettingsOpen(true),
      testId: 'root-admin-email-settings-open',
    })] : []),
    ...(user ? [actionOf.runs({
      label: displayString('page.rootAdmin.emailCheckDelivery'),
      action: { write: checkDeliveryWrite, request: { body: { to: user.email } } },
      testId: 'root-admin-check-delivery',
    })] : []),
  ];

  return (
    <>
      <ListPage
        columns={SYSTEM_EMAIL_COLUMNS}
        empty={displayString('page.rootAdmin.emailsNone')}
        failed={displayString('page.rootAdmin.emailsFailed')}
        header={{
          title: displayString('page.rootAdmin.emailsTitle'),
          titleAside: (
            <HelpTip label={displayString('page.rootAdmin.emailsHelpLabel')} testId="root-admin-notifications-help">
              {displayString('page.rootAdmin.emailsHelp')}
            </HelpTip>
          ),
          facts: group ? settingsFacts(group) : undefined,
          actions,
        }}
        loading={displayString('page.rootAdmin.emailsLoading')}
        read={systemEmails}
        row={{ dialog: (templateKey, close) => <SystemEmailDialog key={templateKey} onClose={close} templateKey={templateKey} /> }}
        rowActions={(email) => (email.previewSentAt === null ? [] : [
          actionOf.opens({
            label: displayString('page.rootAdmin.emailPreview'),
            opens: () => setPreviewed(email),
            testId: `root-admin-system-emails-preview-${email.templateKey}`,
          }),
          actionOf.runs({
            label: displayString('page.rootAdmin.emailSendToMe'),
            action: { write: sendLatestToMeWrite, request: { path: { templateKey: email.templateKey } } },
            testId: `root-admin-system-emails-send-to-me-${email.templateKey}`,
          }),
        ])}
        rowId={(email) => email.templateKey}
        rowName={(email) => enumLabel('EmailTemplateKey', email.templateKey)}
        rowNoun="page.shared.gridRowEmail"
        testId="root-admin-system-emails"
        urlKey="emails"
      />
      {previewed ? <SystemEmailPreviewDialog email={previewed} onClose={() => setPreviewed(null)} /> : null}
      {group && settingsOpen ? <EmailSettingsDialog group={group} onClose={() => setSettingsOpen(false)} /> : null}
    </>
  );
}
