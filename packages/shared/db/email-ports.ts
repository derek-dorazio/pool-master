/**
 * Port for the email outbox (#844): one row per system email per recipient, queued and then
 * sent by the sender loop, or skipped with the reason.
 */

import type {
  ContestEventChangeKind,
  DeliveryOutcomeStatus,
  EmailMessage,
  EmailMessageStatus,
  EmailSkipReason,
  EmailSubject,
  EmailSuppression,
  EmailSuppressionReason,
  EmailTemplateKey,
  OptionalEmailCategory,
} from '../domain';

/** Where one email stands: its status, and why it was skipped when it was. */
export type EmailMessageState = Pick<EmailMessage, 'status' | 'skipReason'>;

interface EmailMessageRecordBase {
  templateKey: EmailTemplateKey;
  recipientUserId?: string;
  recipientEmail: string;
  leagueId?: string;
  contestId?: string;
  entryId?: string;
  invitationId?: string;
  /** A CONTEST_EVENT_CHANGED email's event and what happened to it (#1735); unset on any other. */
  sportEventId?: string;
  eventChangeKind?: ContestEventChangeKind;
  /** A RESCHEDULED email's told start: the start members were told the event moved to (#1735). */
  eventStartsAt?: Date;
  /**
   * What it is about (#2418): recorded in its kind's own table, whose unique key, with the template
   * and the recipient (`emailRecipientKey`, which the repository works out), records the same email
   * once. NONE is never refused as a repeat.
   */
  about: EmailSubject;
  /** The email a root admin's copy repeats (#1870); its subject is NONE. */
  adminCopyOfEmailMessageId?: string;
  /**
   * One email per key, for a template whose subject is not typed yet (its subject is NONE).
   * PENDING REFACTOR #2418: dropped once every template records a typed subject.
   */
  idempotencyKey?: string;
  /** The subject a sweep asks "already told?" about (#1169), without the league or the recipient. */
  noticeAbout?: string;
  fromName: string;
  fromAddress: string;
}

/** An email to record: queued with its rendered content, due at once, or skipped with the reason. */
export type EmailMessageRecord =
  | (EmailMessageRecordBase & {
    status: typeof EmailMessageStatus.QUEUED;
    subject: string;
    textBody: string;
    htmlBody: string;
    listUnsubscribeUrl?: string;
    dueAt: Date;
  })
  | (EmailMessageRecordBase & {
    status: typeof EmailMessageStatus.SKIPPED;
    skipReason: EmailSkipReason;
  });

/** Where one recorded email stands (#1173): its id and status, without its content. */
export interface EmailMessageRecordState extends EmailMessageState {
  id: string;
  /** False when the same email was already recorded (its subject, or its idempotency key): nothing was written. */
  created: boolean;
}

export interface EmailMessageRecordResult {
  message: EmailMessage;
  /** False when the same email was already recorded (its subject, or its idempotency key): nothing was written. */
  created: boolean;
}

/**
 * How one system email has gone out lately (#1870), for the root admin's Notifications page: how
 * many were sent since a moment, when the last one went, and when the newest one whose content
 * the outbox still keeps went (the one a preview shows).
 */
export interface EmailSendSummary {
  templateKey: EmailTemplateKey;
  sentCount: number;
  lastSentAt: Date;
  /** Undefined when no send since then still keeps its content: cleared after 7 days, or a secret. */
  previewSentAt?: Date;
}

/**
 * A sent email with its content still kept (#1870): what the Notifications page previews and
 * sends the root admin a copy of. Every content field is present, unlike a cleared outbox row.
 */
export interface SentEmailContent {
  id: string;
  templateKey: EmailTemplateKey;
  recipientEmail: string;
  fromName: string;
  fromAddress: string;
  subject: string;
  textBody: string;
  htmlBody: string;
  sentAt: Date;
}

export interface EmailMessageRepository {
  /**
   * Which of `sportEventIds` have an email of `eventChangeKind` recorded at or after `since`, in
   * one read (#1735): queued, sent or skipped alike, since each was the told change.
   */
  findEventsToldOfChangeSince(query: { sportEventIds: readonly string[]; eventChangeKind: ContestEventChangeKind; since: Date }): Promise<Set<string>>;
  /**
   * The start each of `sportEventIds` was last told it moved to, by its latest RESCHEDULED email
   * (#1735), in one read; an event never told of a move is absent.
   */
  findLastToldStarts(sportEventIds: readonly string[]): Promise<Map<string, Date>>;
  /** One email by id, or undefined. */
  findById(id: string): Promise<EmailMessage | undefined>;
  /** Records one email, unless its idempotency key is already recorded; then returns that row. */
  record(input: EmailMessageRecord): Promise<EmailMessageRecordResult>;
  /**
   * `record` for many emails in one write (#1173): each is written unless its idempotency key is
   * already recorded. Answers where each stands, in the order given, without reading its content.
   */
  recordMany(inputs: readonly EmailMessageRecord[]): Promise<EmailMessageRecordState[]>;
  /**
   * Claims up to `limit` due emails, oldest due first: queued ones whose time has come, and
   * claimed ones whose claim lapsed (a sender stopped mid-send). Emails of `firstTemplateKeys`
   * come before the rest, so a time-critical email never waits behind a backlog. Each becomes
   * SENDING with one more attempt and is held until `claimUntil`. Rows another sender holds are
   * passed over.
   */
  claimDue(claim: {
    now: Date;
    limit: number;
    claimUntil: Date;
    firstTemplateKeys: readonly EmailTemplateKey[];
  }): Promise<EmailMessage[]>;
  /** SENT. `clearContent` also clears the subject and bodies at once (an email carrying a secret). */
  markSent(id: string, sent: { providerMessageId?: string; sentAt: Date; clearContent: boolean }): Promise<void>;
  /** Back to QUEUED, due at `nextAttemptAt`, keeping the error of the try that failed. */
  markRetry(id: string, retry: { nextAttemptAt: Date; error: string }): Promise<void>;
  /** Back to QUEUED, due at `nextAttemptAt`, with the try not counted: the transport was busy. */
  markThrottled(id: string, nextAttemptAt: Date): Promise<void>;
  /** SKIPPED for good, with its content cleared: EMAIL_CONFIG switched it off after it was queued. */
  markSkipped(id: string, skipReason: EmailSkipReason): Promise<void>;
  /** FAILED for good. `clearContent` as for `markSent`. */
  markFailed(id: string, failed: { error: string; clearContent: boolean }): Promise<void>;
  /**
   * Records what SES reported about a sent email, found by its SES message id: DELIVERED from
   * SENT; BOUNCED or COMPLAINED from SENT or DELIVERED (a bounce or a complaint can follow a
   * delivery); FAILED, with `error`, from SENT when SES rejected it. A report that would move the
   * email backwards, or repeats, changes nothing. Returns the email, or undefined for an id the
   * outbox never sent (another environment's, or a test send from the console).
   */
  recordDeliveryOutcome(
    providerMessageId: string,
    outcome: { status: DeliveryOutcomeStatus; error?: string },
  ): Promise<EmailMessage | undefined>;
  /**
   * Clears the subject and bodies of emails created at or after `from` and before `before`;
   * returns how many. The window keeps each sweep on the `created_at` index: an open-ended
   * cutoff re-reads every email cleared before, and the planner scans the whole table for it.
   */
  clearContentCreatedBetween(from: Date, before: Date): Promise<number>;
  /**
   * Deletes up to `limit` emails created before `cutoff`; returns how many. One batch, so a
   * caller deleting many rows never holds one long-running delete.
   */
  deleteBatchCreatedBefore(cutoff: Date, limit: number): Promise<number>;
  /**
   * Whether an email of `templateKey` about the contest is recorded with the notice subject
   * `noticeAbout` (#1169): for anyone, in any state.
   */
  existsForContest(query: { contestId: string; templateKey: EmailTemplateKey; noticeAbout: string }): Promise<boolean>;
  /**
   * The leagues an email of `templateKey` is recorded from, by each of `noticeAbouts` (#1169), in
   * one read matching the subject exactly: for anyone, in any state. A subject nothing is
   * recorded about has an empty set.
   */
  findLeagueIdsByNotice(query: { templateKey: EmailTemplateKey; noticeAbouts: readonly string[] }): Promise<Map<string, Set<string>>>;
  /**
   * Every email key sent at or after `since` (#1870): how many, the last send, and the last send
   * that still keeps its content, in two grouped reads however many emails there are. A key
   * nothing was sent of is absent. Sent means the transport accepted it, whatever SES said after.
   * A root admin's copy (`adminCopyOfEmailMessageId`) is not a send.
   */
  summarizeSentSince(since: Date): Promise<EmailSendSummary[]>;
  /**
   * The newest email of `templateKey` sent at or after `since` that still keeps its subject and
   * bodies (#1870), or undefined. Never a root admin's copy.
   */
  findLatestSentWithContent(templateKey: EmailTemplateKey, since: Date): Promise<SentEmailContent | undefined>;
  /** Where each invitation's latest email of `templateKey` stands, by invitation id. */
  findLatestStateByInvitations(
    invitationIds: string[],
    templateKey: EmailTemplateKey,
  ): Promise<Map<string, EmailMessageState>>;
}

/** Addresses the app no longer emails (#844 slice 4): a permanent bounce or a complaint. */
export interface EmailSuppressionRepository {
  /** Adds the address (lower-cased) unless it is already there; the first reason stands. */
  suppress(input: { email: string; suppressionReason: EmailSuppressionReason; emailMessageId?: string }): Promise<void>;
  /** The address's suppression, if it has one. */
  findByEmail(email: string): Promise<EmailSuppression | undefined>;
  /** Which of the addresses are suppressed, lower-cased, in one read (#1173). */
  findSuppressedEmails(emails: readonly string[]): Promise<Set<string>>;
}

/** The categories of email each user turned off (#844 slice 5); a category not listed is on. */
export interface EmailOptOutRepository {
  findByUser(userId: string): Promise<OptionalEmailCategory[]>;
  isOptedOut(userId: string, category: OptionalEmailCategory): Promise<boolean>;
  /** Which of the users turned the category off, in one read (#1173). */
  findOptedOutUsers(userIds: readonly string[], category: OptionalEmailCategory): Promise<Set<string>>;
  /** Turns the category off (`optedOut` true) or back on; repeating either changes nothing. */
  setOptedOut(userId: string, category: OptionalEmailCategory, optedOut: boolean): Promise<void>;
}
