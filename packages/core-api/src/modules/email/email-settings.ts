/**
 * EMAIL_CONFIG (#450): whether system email is sent, which templates are on, and who it may go
 * to. Root admins change it on /manage/notifications; every core-api task sees a save within the
 * settings refresh. Transport and sender address stay in env (`EMAIL_PROVIDER`, `SMTP_*`,
 * `SES_*`), since they describe how the deployment is wired. EmailService reads it on every
 * email it records, and the sender reads the rate, the switches and the allow list on every batch.
 */

import { EmailConfigSchema } from '@poolmaster/shared/dto';
import type { EmailConfig } from '@poolmaster/shared/dto';
import { EmailSkipReason, type EmailTemplateDefinition, type EmailTemplateDefinitionOf, type SwitchableEmailTemplateKey } from '@poolmaster/shared/domain';
import { AppEnvironment } from '../../core/config';
import { defineSettingsGroup } from '../platform/settings-group';
import type { MailDeliveryProviderName } from './mail-delivery';
import { DomainEventType } from '../domain-events/domain-event';

export const EMAIL_SETTINGS = defineSettingsGroup<EmailConfig>({
  key: 'EMAIL_CONFIG',
  title: 'Email',
  description: 'Whether system email is sent, which emails, and who it may go to.',
  schema: EmailConfigSchema,
  // QA sends nothing until a root admin turns it on, normally with an allow list; everywhere else must send.
  defaults: (environment) => ({
    enabled: environment !== AppEnvironment.QA,
    allowedRecipients: [],
    sendRatePerSecond: 10,
    entryReminderHours: [48, 24, 3],
    manualEntryReminderWaitHours: 24,
    standingsBufferMinutes: 30,
    rescheduleNoticeGapHours: 24,
    weeklyDigestHour: 3,
    templates: {
      LEAGUE_MEMBER_INVITE: true,
      LEAGUE_JOIN_SUCCESS: true,
      SQUAD_OWNER_INVITE: true,
      SQUAD_OWNER_ADDED: true,
      CONTEST_ENTRY_COMPLETED: true,
      CONTEST_STARTED_SUMMARY: true,
      CONTEST_ENTRY_REMINDER: true,
      CONTEST_ENTRY_REMINDER_SEND: true,
      CONTEST_OPENED: true,
      CONTEST_STANDINGS: true,
      CONTEST_RESULTS: true,
      CONTEST_EVENT_CHANGED: true,
      CONTEST_RESULTS_CORRECTED: true,
      EVENT_COMING_UP: true,
      EVENT_READY_FOR_CONTESTS: true,
      EVENT_WEEKLY_DIGEST: true,
      LEAGUE_MEMBER_JOINED: true,
      CONTEST_EXPANDED: true,
      LEAGUE_PLAN_PREVIEW_ENDING: true,
      CONTEST_NOT_OPEN: true,
      EVENT_STILL_DRAFT: true,
      SLOT_RESETTLED_AUTOMATICALLY: true,
      YEAR_IN_REVIEW: true,
    },
  }),
  // Each open and live contest's next reminder was worked out from the old hours (#1366), so new
  // hours have them all worked out again. Only the set of hours matters, not the order typed.
  followUps: {
    events: [{ type: DomainEventType.ENTRY_REMINDER_HOURS_CHANGED }],
    changed: (next, previous) => !sameHours(next.entryReminderHours, previous.entryReminderHours),
  },
});

function sameHours(left: readonly number[], right: readonly number[]): boolean {
  const rightHours = new Set(right);
  return new Set(left).size === rightHours.size && left.every((hour) => rightHours.has(hour));
}

/** Whether EMAIL_CONFIG has a switch for the email, as its definition says. */
export function hasSettingsSwitch(template: EmailTemplateDefinition): template is EmailTemplateDefinitionOf<SwitchableEmailTemplateKey> {
  return template.settingsSwitch;
}

/**
 * Why EMAIL_CONFIG stops an email of `template` now: all email switched off, or this email's
 * own switch off. Asked when an email is recorded and again just before it is sent (#1503), so a
 * switch turned off while email waits in the outbox stops it too.
 */
export function emailSwitchedOffReason(config: EmailConfig, template: EmailTemplateDefinition): EmailSkipReason | undefined {
  if (!config.enabled) return EmailSkipReason.EMAIL_DISABLED;
  if (hasSettingsSwitch(template) && !config.templates[template.code]) return EmailSkipReason.TEMPLATE_DISABLED;
  return undefined;
}

/**
 * Domains reserved by RFC 2606 and RFC 6761: no mail server answers for them, so a real transport
 * would only collect hard bounces. The e2e smoke users on QA are `@e2e.invalid`.
 */
const RESERVED_TOP_LEVEL_DOMAINS = ['invalid', 'test', 'example', 'localhost'];
const RESERVED_DOMAINS = ['example.com', 'example.net', 'example.org'];

/**
 * Whether `address` may be emailed here: on the "Only send to" list when it has one, and not at a
 * reserved domain on SES. Asked when an email is recorded and again just before it is sent
 * (#1512), so tightening the list while email waits in the outbox stops it too. Reserved domains
 * are refused only by SES, which delivers to the internet; Mailpit and the test SMTP sink catch
 * every address. The list applies on every transport.
 */
export function mayReceive(address: string, config: EmailConfig, providerName: MailDeliveryProviderName): boolean {
  const normalized = address.toLowerCase();
  if (providerName === 'ses' && isReservedDomain(domainOf(normalized))) return false;
  if (config.allowedRecipients.length === 0) return true;
  return config.allowedRecipients.some((pattern) => (
    pattern.startsWith('@') ? normalized.endsWith(pattern) : normalized === pattern
  ));
}

/** The part of an address after its last `@`. */
export function domainOf(address: string): string {
  return address.slice(address.lastIndexOf('@') + 1);
}

function isReservedDomain(domain: string): boolean {
  const topLevel = domain.slice(domain.lastIndexOf('.') + 1);
  return RESERVED_TOP_LEVEL_DOMAINS.includes(topLevel)
    || RESERVED_DOMAINS.some((reserved) => domain === reserved || domain.endsWith(`.${reserved}`));
}
