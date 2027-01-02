import { useNavigate } from 'react-router';
import { z } from 'zod';
import { displayString } from '@poolmaster/contract/display-strings';
import { zEmailConfig } from '@poolmaster/contract/sdk/schemas';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { FormPage, Page } from '@/features/shared/ui';
import { saveEmailSettingsWrite, settingsSave } from './settings-write';
import { settingsGroupRead, type EmailSettingsGroup } from './use-settings-groups';

/**
 * The stored settings, and the version they were read at, which the save is checked against. Both
 * are part of what the form opens with, so they are the page's latest answer and stay it. Each
 * email's own switch has no field here: its row changes it. Settings never saved have no version,
 * which the form holds as empty text.
 */
const emailSettingsSchema = zEmailConfig.extend({ openedAt: z.string() });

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
  return (
    <FormPage
      cancelTo={pathTo('manageNotifications')}
      fields={(field) => [
        field.yesNo('enabled', {
          label: displayString('page.rootAdmin.emailSettingsSend'),
          helperText: ({ enabled }) => (enabled ? undefined : displayString('page.rootAdmin.emailSettingsSendOff')),
        }),
        field.lines('allowedRecipients', {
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
      request={({ openedAt, ...value }) => settingsSave({ ...group, updatedAt: openedAt || null }, value)}
      schema={emailSettingsSchema}
      testId="root-admin-email-settings"
      then={() => void navigate(pathTo('manageNotifications'))}
      title={displayString('page.rootAdmin.emailSettingsSection')}
      inSection
      values={{ ...group.value, openedAt: group.updatedAt ?? '' }}
      write={saveEmailSettingsWrite}
    />
  );
}
