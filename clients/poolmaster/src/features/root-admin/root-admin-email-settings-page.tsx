import { useState } from 'react';
import { useNavigate } from 'react-router';
import { z } from 'zod';
import { displayString } from '@poolmaster/contract/display-strings';
import { zEmailConfig } from '@poolmaster/contract/sdk/schemas';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { formText, FormPage, Page } from '@/features/shared/ui';
import { saveEmailSettingsWrite, settingsSave } from './settings-write';
import { settingsGroupRead, type EmailSettingsGroup } from './use-settings-groups';

/**
 * The stored settings, but for the recipients, which are typed as one box with a line each, and
 * each email's own switch, which its row changes. Which lines are addresses or domains is the
 * API's check.
 */
const emailSettingsSchema = zEmailConfig.omit({ templates: true }).extend({ allowedRecipients: z.string() });

/** The typed lines as the request's list; blank lines are ignored, and the API refuses a bad one. */
function recipientsOf(typed: string) {
  return typed.split('\n').map((line) => formText().parse(line)).filter(Boolean);
}

/** Manage › Settings › Notifications › Email settings (#1872): what every system email obeys. Root admin, desktop only. */
export function RootAdminEmailSettingsPage() {
  return (
    <Page
      header={() => ({ title: displayString('page.rootAdmin.emailSettings') })}
      reads={settingsGroupRead('EMAIL_CONFIG')}
      testId="root-admin-email-settings-page"
      wayBack={{ back: { label: displayString('page.rootAdmin.emailsTitle'), to: pathTo('manageNotifications') } }}
    >
      {(group) => <EmailSettingsForm group={group} />}
    </Page>
  );
}

function EmailSettingsForm({ group }: { group: EmailSettingsGroup }) {
  const navigate = useNavigate();
  // The version the form opened with, which its save is checked against.
  const [opened] = useState(group);
  const { templates, allowedRecipients, ...settings } = opened.value;

  return (
    <FormPage
      cancelTo={pathTo('manageNotifications')}
      fields={(field) => [
        field.yesNo('enabled', {
          label: displayString('page.rootAdmin.emailSettingsSend'),
          helperText: ({ enabled }) => (enabled ? undefined : displayString('page.rootAdmin.emailSettingsSendOff')),
        }),
        field.longText('allowedRecipients', {
          label: displayString('page.rootAdmin.emailSettingsRecipients'),
          helperText: displayString('page.rootAdmin.emailSettingsRecipientsHelp'),
        }),
        field.number('sendRatePerSecond', {
          label: displayString('page.rootAdmin.emailSettingsRate'),
          helperText: displayString('page.rootAdmin.emailSettingsRateHelp'),
        }),
        field.numbers('entryReminderHours', {
          label: displayString('page.rootAdmin.emailSettingsReminderHours'),
          helperText: displayString('page.rootAdmin.emailSettingsReminderHoursHelp'),
        }),
        field.number('manualEntryReminderWaitHours', {
          label: displayString('page.rootAdmin.emailSettingsManualWait'),
          helperText: displayString('page.rootAdmin.emailSettingsManualWaitHelp'),
        }),
        field.number('standingsBufferMinutes', {
          label: displayString('page.rootAdmin.emailSettingsStandingsDelay'),
          helperText: displayString('page.rootAdmin.emailSettingsStandingsDelayHelp'),
        }),
        field.number('rescheduleNoticeGapHours', {
          label: displayString('page.rootAdmin.emailSettingsMovedGap'),
          helperText: displayString('page.rootAdmin.emailSettingsMovedGapHelp'),
        }),
        field.number('weeklyDigestHour', {
          label: displayString('page.rootAdmin.emailSettingsDigestHour'),
          helperText: displayString('page.rootAdmin.emailSettingsDigestHourHelp'),
        }),
      ]}
      request={(values) => settingsSave(opened, { ...values, allowedRecipients: recipientsOf(values.allowedRecipients), templates })}
      schema={emailSettingsSchema}
      testId="root-admin-email-settings"
      then={() => void navigate(pathTo('manageNotifications'))}
      title={displayString('page.rootAdmin.emailSettingsSection')}
      inSection
      values={{ ...settings, allowedRecipients: allowedRecipients.join('\n') }}
      write={saveEmailSettingsWrite}
    />
  );
}
