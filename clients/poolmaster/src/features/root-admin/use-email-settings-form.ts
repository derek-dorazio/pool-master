import { formText } from '@/features/shared/ui/form-text';
import { requestMaxItems, requestNumberRange } from '@/features/shared/ui/request-bounds';
import { zEmailConfig, zEmailRecipientPattern } from '@poolmaster/contract/sdk/schemas';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import type { EmailConfig, SettingsGroup } from '@/lib/api';
import { numberFieldErrors } from '@/lib/number-field-errors';
import { useSettingsGroupForm } from './use-settings-group-form';

export type EmailSettingsGroup = Extract<SettingsGroup, { key: 'EMAIL_CONFIG' }>;

/** One allowed recipient per line; blank lines are ignored. */
function recipientLines(text: string): string[] {
  return text.split('\n').map((line) => formText().parse(line)).filter(Boolean);
}

/** Comma-separated hours; blanks are ignored. */
function reminderHourItems(text: string): string[] {
  return text.split(',').map((item) => formText().parse(item)).filter(Boolean);
}

const ReminderHoursSchema = zEmailConfig.shape.entryReminderHours;
const REMINDER_HOURS_RANGE = requestNumberRange(ReminderHoursSchema.element);
const REMINDER_HOURS_MESSAGE = `List up to ${String(requestMaxItems(ReminderHoursSchema))} whole numbers of hours from ${String(REMINDER_HOURS_RANGE.min)} to ${String(REMINDER_HOURS_RANGE.max)}, separated by commas.`;

const MAX_RECIPIENTS = requestMaxItems(zEmailConfig.shape.allowedRecipients);

/** The lowest and highest value of each number the form sets, from the API's schema (#4152). */
export const EMAIL_NUMBER_RANGES = {
  sendRatePerSecond: requestNumberRange(zEmailConfig.shape.sendRatePerSecond),
  manualEntryReminderWaitHours: requestNumberRange(zEmailConfig.shape.manualEntryReminderWaitHours),
  standingsBufferMinutes: requestNumberRange(zEmailConfig.shape.standingsBufferMinutes),
  rescheduleNoticeGapHours: requestNumberRange(zEmailConfig.shape.rescheduleNoticeGapHours),
  weeklyDigestHour: requestNumberRange(zEmailConfig.shape.weeklyDigestHour),
};

/**
 * The stored shape, except that the allowed recipients are one box, one address or @domain per
 * line, and the entry reminders one box of comma-separated hours.
 */
const EmailSettingsFormSchema = zEmailConfig.extend({
  entryReminderHours: z.string().superRefine((text, context) => {
    const parsed = ReminderHoursSchema.safeParse(reminderHourItems(text).map(Number));
    if (!parsed.success) {
      context.addIssue({ code: 'custom', message: REMINDER_HOURS_MESSAGE });
    }
  }),
  allowedRecipients: z.string().superRefine((text, context) => {
    const lines = recipientLines(text);
    const invalid = lines.find((line) => !zEmailRecipientPattern.safeParse(line).success);
    if (invalid !== undefined) {
      context.addIssue({ code: 'custom', message: `"${invalid}" is not an email address or @domain.` });
    } else if (lines.length > MAX_RECIPIENTS) {
      context.addIssue({ code: 'custom', message: `List at most ${String(MAX_RECIPIENTS)} addresses or domains.` });
    }
  }),
});
type EmailSettingsFormValues = z.infer<typeof EmailSettingsFormSchema>;

const emailErrors = numberFieldErrors({
  sendRatePerSecond: {
    schema: zEmailConfig.shape.sendRatePerSecond,
    range: (min, max) => `From ${min} to ${max} emails a second.`,
    blank: 'Enter a number of emails a second.',
    whole: 'Whole emails a second only.',
  },
  manualEntryReminderWaitHours: {
    schema: zEmailConfig.shape.manualEntryReminderWaitHours,
    range: (min, max) => `From ${min} to ${max} hours.`,
    blank: 'Enter a number of hours.',
    whole: 'Whole hours only.',
  },
  standingsBufferMinutes: {
    schema: zEmailConfig.shape.standingsBufferMinutes,
    range: (min, max) => `From ${min} to ${max} minutes.`,
    blank: 'Enter a number of minutes.',
    whole: 'Whole minutes only.',
  },
  rescheduleNoticeGapHours: {
    schema: zEmailConfig.shape.rescheduleNoticeGapHours,
    range: (min, max) => `From ${min} to ${max} hours.`,
    blank: 'Enter a number of hours.',
    whole: 'Whole hours only.',
  },
  weeklyDigestHour: {
    schema: zEmailConfig.shape.weeklyDigestHour,
    range: (min, max) => `An hour from ${min} to ${max}.`,
    blank: 'Enter an hour.',
    whole: 'A whole hour only.',
  },
});

function toFormValues(config: EmailConfig): EmailSettingsFormValues {
  return {
    ...config,
    templates: { ...config.templates },
    allowedRecipients: config.allowedRecipients.join('\n'),
    entryReminderHours: config.entryReminderHours.join(', '),
  };
}

function toConfig(values: EmailSettingsFormValues): EmailConfig {
  return {
    ...values,
    allowedRecipients: recipientLines(values.allowedRecipients)
      .map((line) => zEmailRecipientPattern.parse(line)),
    entryReminderHours: ReminderHoursSchema.parse(reminderHourItems(values.entryReminderHours).map(Number)),
  };
}

export type EmailSettingsForm = ReturnType<typeof useEmailSettingsForm>;

/**
 * The email settings' form (#450, #1872), for the ⚙ Email settings dialog's Edit. The draft is
 * taken from the group once, when the dialog opens, so a background refetch never overwrites an
 * admin's edits; the save sends the `updatedAt` the draft was taken from, and a 409 offers to
 * fetch and load the newer value. Each email's own switch is edited from its row, not here.
 */
export function useEmailSettingsForm(group: EmailSettingsGroup) {
  return useSettingsGroupForm({
    group,
    resolver: zodResolver(EmailSettingsFormSchema, { error: emailErrors }),
    toForm: toFormValues,
    toValue: toConfig,
  });
}

/** The draft's values for the group as it is now, which Edit starts from. */
export function emailSettingsFormValues(group: EmailSettingsGroup): EmailSettingsFormValues {
  return toFormValues(group.value);
}
