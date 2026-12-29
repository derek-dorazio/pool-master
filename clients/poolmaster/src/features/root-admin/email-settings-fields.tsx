import { Notice, Checkbox, FormField, Input, Text, Textarea } from '@/features/shared/ui';
import { SettingsSaveError } from './settings-save-error';
import { EMAIL_NUMBER_RANGES, type EmailSettingsForm } from './use-email-settings-form';

/** A number field's range in its help, from the same range its input takes. */
function rangeText(field: keyof typeof EMAIL_NUMBER_RANGES): string {
  const { min, max } = EMAIL_NUMBER_RANGES[field];
  return `from ${String(min)} to ${String(max)}`;
}

/** The email settings' fields, without the dialog's Cancel and Save. */
export function EmailSettingsFields({ settings }: { settings: EmailSettingsForm }) {
  const { conflicted, form, loadLatest, saveMutation } = settings;
  const enabled = form.watch('enabled');

  return (
    <div className="space-y-4" data-testid="root-admin-email-settings-form">
      {enabled ? null : (
        <Notice data-testid="root-admin-email-settings-off-warning" title="Email is off" tone="warning">
          No system email is sent: invitations, welcomes, entry confirmations and contest notices are all skipped. Invites by email still succeed.
        </Notice>
      )}
      <label className="flex items-center gap-2">
        <Checkbox data-testid="root-admin-email-settings-enabled" {...form.register('enabled')} />
        <Text>Send system email</Text>
      </label>
      <FormField
        error={form.formState.errors.allowedRecipients?.message}
        helperText="One address or @domain per line. When the list is not empty, email goes only to these recipients and every other one is skipped. Leave it empty to email everyone."
        label="Only send to"
      >
        <Textarea data-testid="root-admin-email-settings-allowed-recipients" rows={4} {...form.register('allowedRecipients')} />
      </FormField>
      <FormField
        error={form.formState.errors.sendRatePerSecond?.message}
        helperText={`The most emails each server sends a second, ${rangeText('sendRatePerSecond')}. Keep the total for all servers within the SES sending rate.`}
        label="Emails a second"
      >
        <Input
          data-testid="root-admin-email-settings-send-rate"
          inputMode="numeric"
          type="number"
          {...EMAIL_NUMBER_RANGES.sendRatePerSecond}
          {...form.register('sendRatePerSecond', { valueAsNumber: true })}
        />
      </FormField>
      <FormField
        error={form.formState.errors.entryReminderHours?.message}
        helperText="Hours before a contest's picks close, separated by commas. Each reminder goes to every member with nothing submitted, all at the same moment."
        label="Entry reminders"
      >
        <Input data-testid="root-admin-email-settings-reminder-hours" {...form.register('entryReminderHours')} />
      </FormField>
      <FormField
        error={form.formState.errors.manualEntryReminderWaitHours?.message}
        helperText={`Hours, ${rangeText('manualEntryReminderWaitHours')}, before a commissioner can send a contest's entry reminder by hand again. The automatic reminders aren't affected.`}
        label="Reminders sent by hand"
      >
        <Input
          data-testid="root-admin-email-settings-manual-reminder-wait"
          inputMode="numeric"
          type="number"
          {...EMAIL_NUMBER_RANGES.manualEntryReminderWaitHours}
          {...form.register('manualEntryReminderWaitHours', { valueAsNumber: true })}
        />
      </FormField>
      <FormField
        error={form.formState.errors.standingsBufferMinutes?.message}
        helperText={`Minutes after a round or event finishes before its standings email goes, ${rangeText('standingsBufferMinutes')}, so a late score correction lands first.`}
        label="Standings email delay"
      >
        <Input
          data-testid="root-admin-email-settings-standings-buffer"
          inputMode="numeric"
          type="number"
          {...EMAIL_NUMBER_RANGES.standingsBufferMinutes}
          {...form.register('standingsBufferMinutes', { valueAsNumber: true })}
        />
      </FormField>
      <FormField
        error={form.formState.errors.rescheduleNoticeGapHours?.message}
        helperText={`Hours, ${rangeText('rescheduleNoticeGapHours')}, before a feed's next move of an event's start tells members again. A move inside that time still moves the event and its picks deadline, but sends no second email and raises a finding instead. A root admin's own move always tells them.`}
        label="Moved start emails"
      >
        <Input
          data-testid="root-admin-email-settings-reschedule-gap"
          inputMode="numeric"
          type="number"
          {...EMAIL_NUMBER_RANGES.rescheduleNoticeGapHours}
          {...form.register('rescheduleNoticeGapHours', { valueAsNumber: true })}
        />
      </FormField>
      <FormField
        error={form.formState.errors.weeklyDigestHour?.message}
        helperText={`The hour, ${rangeText('weeklyDigestHour')} in US Eastern time, every league's weekly event digest goes on Monday, and a busy day's new members are told the next day.`}
        label="Weekly digest hour"
      >
        <Input
          data-testid="root-admin-email-settings-digest-hour"
          inputMode="numeric"
          type="number"
          {...EMAIL_NUMBER_RANGES.weeklyDigestHour}
          {...form.register('weeklyDigestHour', { valueAsNumber: true })}
        />
      </FormField>
      <SettingsSaveError
        conflicted={conflicted}
        error={saveMutation.error}
        fallback="We could not save the email settings."
        onLoadLatest={loadLatest}
        testId="root-admin-email-settings-error"
      />
    </div>
  );
}
