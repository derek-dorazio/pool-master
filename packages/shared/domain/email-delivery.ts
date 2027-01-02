import { EmailMessageStatus, EmailSkipReason, OptionalEmailCategory, ProviderSyncFindingSeverity, type EmailCategory } from '@poolmaster/contract';
import type { AnyStatusMove, FromsInto, StatusMove, StatusMoves } from './status-moves';

/**
 * An email's declared status moves (#3160). A sender claims a QUEUED email, or a SENDING one whose
 * claim ran out, into SENDING; the send ends it SENT, FAILED or SKIPPED, or puts it back QUEUED for
 * a later try; a delivery report then moves a sent email on as `DELIVERY_OUTCOME_FROM` says.
 * SKIPPED, FAILED (after its send), BOUNCED and COMPLAINED are final. Written only in the email
 * message repository adapter.
 */
export const EMAIL_MESSAGE_STATUS_MOVES = {
  [EmailMessageStatus.QUEUED]: [EmailMessageStatus.SENDING],
  [EmailMessageStatus.SENDING]: [EmailMessageStatus.SENDING, EmailMessageStatus.QUEUED, EmailMessageStatus.SENT, EmailMessageStatus.FAILED, EmailMessageStatus.SKIPPED],
  [EmailMessageStatus.SENT]: [EmailMessageStatus.DELIVERED, EmailMessageStatus.BOUNCED, EmailMessageStatus.COMPLAINED, EmailMessageStatus.FAILED],
  [EmailMessageStatus.DELIVERED]: [EmailMessageStatus.BOUNCED, EmailMessageStatus.COMPLAINED],
  [EmailMessageStatus.FAILED]: [],
  [EmailMessageStatus.SKIPPED]: [],
  [EmailMessageStatus.BOUNCED]: [],
  [EmailMessageStatus.COMPLAINED]: [],
} as const satisfies StatusMoves<EmailMessageStatus>;

/** A declared move of an email's status: into `To`, or any declared move. */
export type EmailMessageStatusMove<To extends EmailMessageStatus = EmailMessageStatus> = To extends EmailMessageStatus
  ? ([To] extends [AnyStatusMove<typeof EMAIL_MESSAGE_STATUS_MOVES>['to']] ? StatusMove<typeof EMAIL_MESSAGE_STATUS_MOVES, To> : never)
  : never;

/** What an SES delivery event can make of a sent email (#844 slice 4). */
export type DeliveryOutcomeStatus =
  | typeof EmailMessageStatus.DELIVERED
  | typeof EmailMessageStatus.BOUNCED
  | typeof EmailMessageStatus.COMPLAINED
  | typeof EmailMessageStatus.FAILED;

/**
 * The statuses each delivery outcome may follow. SES reports arrive in any order and may repeat,
 * so an outcome only ever moves an email forward: a delivery follows the send; a bounce or a
 * complaint can come after a delivery; a rejection only follows the send. A report from any other
 * status changes nothing. Each is a part of the moves `EMAIL_MESSAGE_STATUS_MOVES` declares into it.
 */
export const DELIVERY_OUTCOME_FROM = {
  [EmailMessageStatus.DELIVERED]: [EmailMessageStatus.SENT],
  [EmailMessageStatus.BOUNCED]: [EmailMessageStatus.SENT, EmailMessageStatus.DELIVERED],
  [EmailMessageStatus.COMPLAINED]: [EmailMessageStatus.SENT, EmailMessageStatus.DELIVERED],
  [EmailMessageStatus.FAILED]: [EmailMessageStatus.SENT],
} as const satisfies { readonly [To in DeliveryOutcomeStatus]: readonly FromsInto<typeof EMAIL_MESSAGE_STATUS_MOVES, To>[] };


/**
 * Whether an email in each status did not reach the person for a reason its sender should act on:
 * it failed, bounced or was marked as spam. A skipped email is decided by why it was skipped.
 */
const STATUS_IS_PROBLEM = {
  [EmailMessageStatus.QUEUED]: false,
  [EmailMessageStatus.SENDING]: false,
  [EmailMessageStatus.SENT]: false,
  [EmailMessageStatus.DELIVERED]: false,
  [EmailMessageStatus.FAILED]: true,
  [EmailMessageStatus.SKIPPED]: false,
  [EmailMessageStatus.BOUNCED]: true,
  [EmailMessageStatus.COMPLAINED]: true,
} as const satisfies Record<EmailMessageStatus, boolean>;

/**
 * Whether an email has a problem its sender should act on (#4391), such as by trying another
 * address: it failed, bounced or was marked as spam, or was not sent because the address is on the
 * suppression list. An email a setting, a plan or the recipient's own choice held back has none, and
 * neither has a thing no email was sent for (null), such as a join link.
 */
export function emailHasProblem(email: { status: EmailMessageStatus; skipReason?: EmailSkipReason } | null): boolean {
  return email !== null && (STATUS_IS_PROBLEM[email.status] || email.skipReason === EmailSkipReason.SUPPRESSED);
}

/**
 * How serious a kind of email we failed to send is on Findings (#4595): an ERROR, as the people it
 * was for were not told. It needs action while open, so it counts in the Findings menu.
 */
export const FAILED_EMAIL_FINDING_SEVERITY = ProviderSyncFindingSeverity.ERROR;

/** Whether a member can turn this email category off. */
export function isOptionalEmailCategory(category: EmailCategory): category is OptionalEmailCategory {
  return Object.values<EmailCategory>(OptionalEmailCategory).includes(category);
}

/** The most addresses or domains the limit on who is sent email may name (#450). */
export const EMAIL_ALLOWED_RECIPIENTS_MAX = 100;

/** The furthest ahead of a contest's picks closing an entry reminder may go (#845). */
export const ENTRY_REMINDER_HOURS_MAX = 168;

/** The most entry reminders a contest's picks closing may send (#845). */
export const ENTRY_REMINDERS_MAX = 5;

/** The longest a commissioner may be made to wait between two entry reminders sent by hand (#4109). */
export const MANUAL_ENTRY_REMINDER_WAIT_HOURS_MAX = 168;

/** The longest after a round, week or event finishes that its standings email may wait (#877). */
export const STANDINGS_BUFFER_MINUTES_MAX = 240;

/** The longest after members are told an event's start moved that a feed's next move may stay untold (#1735). */
export const RESCHEDULE_NOTICE_GAP_HOURS_MAX = 168;

/** How far back a system email's sent count and latest send look, on the root admin's Notifications page. */
export const SENT_WINDOW_DAYS = 30;

/**
 * Domains reserved by RFC 2606 and RFC 6761: no mail server answers for them, so a transport that
 * delivers to the internet would only collect hard bounces. The e2e smoke users on QA are `@e2e.invalid`.
 */
export const RESERVED_EMAIL_TOP_LEVEL_DOMAINS: readonly string[] = ['invalid', 'test', 'example', 'localhost'];
export const RESERVED_EMAIL_DOMAINS: readonly string[] = ['example.com', 'example.net', 'example.org'];
