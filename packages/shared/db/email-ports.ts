/**
 * Ports for the email outbox (#844): one row per system email per recipient, queued and then
 * sent by the sender loop, or skipped with the reason. The app records and reads emails through
 * `EmailMessageRepository`; the sender claims them and records how each try ended through
 * `EmailMessageDelivery`, which only the sender is handed (#4594).
 */

import type {
  DeliveryOutcomeStatus,
  EmailMessage,
  EmailMessageStatus,
  EmailLeagueSubjectQuery,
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
  /**
   * What it is about (#2418): recorded in its kind's own table, whose unique key, with the template
   * and the recipient (`emailRecipientKey`, which the repository works out), records the same email
   * once. NONE is never refused as a repeat.
   */
  about: EmailSubject;
  /** The email a root admin's copy repeats (#1870); its subject is NONE. */
  adminCopyOfEmailMessageId?: string;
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
  /** False when the same email was already recorded (its template, recipient and subject): nothing was written. */
  created: boolean;
}

export interface EmailMessageRecordResult {
  message: EmailMessage;
  /** False when the same email was already recorded (its template, recipient and subject): nothing was written. */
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

/** The open failures of one kind of system email (#4595): what one Findings row shows. */
export interface FailedEmailKind {
  templateKey: EmailTemplateKey;
  /** How many of it failed since one was last sent. */
  failedCount: number;
  /** When the newest of them was queued. */
  newestQueuedAt: Date;
  /**
   * Why the newest of them failed, null only when its row holds no error. Of emails queued together,
   * the error most of the kind's failures share, then the first by its text.
   */
  newestError: string | null;
}

/** The claim a send was tried under: the email and the attempt `claimDue` gave it (#3021). */
export type EmailMessageClaim = Pick<EmailMessage, 'id' | 'attempts'>;

/**
 * The record of every system email: what the app uses to record one, to ask what was already told,
 * and to read and clean up what was sent. It cannot claim an email or end a try
 * (`EmailMessageDelivery`).
 */
export interface EmailMessageRepository {
  /**
   * Which of `sportEventIds` had a contest told it moved at or after `since`, in one read (#1735):
   * queued, sent or skipped alike, since each was the told change.
   * Due: a since-window: the events a move email already went out for since the caller's time, so it is not sent twice.
   * Don't use for: which leagues an email went to about a subject (`findLeaguesTold`).
   */
  findEventsToldOfMoveSince(query: { sportEventIds: readonly string[]; since: Date }): Promise<Set<string>>;
  /**
   * The start each of `sportEventIds` was last told it moved to, by its latest move email (#1735),
   * in one read; an event never told of a move is absent.
   */
  findLastToldStarts(sportEventIds: readonly string[]): Promise<Map<string, Date>>;
  /**
   * The start one contest's members were last told its event moved to, by the latest move email
   * any job but `exceptBackgroundJobId` recorded (#3039); undefined when none did. The move email's
   * job reads it to tell a move once, and still finish its own earlier try.
   */
  findLastToldStartOfContest(query: { contestId: string; sportEventId: string; exceptBackgroundJobId: string }): Promise<Date | undefined>;
  /**
   * The lock one contest's members were last told its entries on the event close at, and when, by the
   * latest lock-moved email any job but `exceptBackgroundJobId` recorded (#3440); undefined when none
   * did. The lock-moved job reads it to tell a lock once, hold a move inside the reschedule notice
   * gap, and still finish its own earlier try.
   */
  findLastToldLockOfContest(query: { contestId: string; sportEventId: string; exceptBackgroundJobId: string }): Promise<{ locksAt: Date; toldAt: Date } | undefined>;
  /** One email by id, or undefined. */
  findById(id: string): Promise<EmailMessage | undefined>;
  /** Records one email, unless the same email (its template, recipient and subject) is recorded; then returns that one. */
  record(input: EmailMessageRecord): Promise<EmailMessageRecordResult>;
  /**
   * `record` for many emails at once (#1173): each is written unless the same email is already
   * recorded, or named earlier in the batch. Answers where each stands, in the order given, without reading its content.
   */
  recordMany(inputs: readonly EmailMessageRecord[]): Promise<EmailMessageRecordState[]>;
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
   * Due: retention: sent emails' content created in the window is cleared.
   */
  clearContentCreatedBetween(from: Date, before: Date): Promise<number>;
  /**
   * Deletes up to `limit` emails created before `cutoff`; returns how many. One batch, so a
   * caller deleting many rows never holds one long-running delete.
   * Due: retention: emails created before the cutoff are deleted.
   */
  deleteBatchCreatedBefore(cutoff: Date, limit: number): Promise<number>;
  /**
   * Whether an email of `templateKey` is recorded about each of `abouts` (#1169, #2418), in the
   * order given: for anyone, in any state, matching the subject whole. One read a subject kind.
   */
  findTold(query: { templateKey: EmailTemplateKey; abouts: readonly EmailSubject[] }): Promise<boolean[]>;
  /**
   * The leagues an email of `templateKey` is recorded from about each of `abouts`, a league-scoped
   * subject without its league (#1169, #2418), in the order given: for anyone, in any state. A
   * subject nothing is recorded about has an empty set. One read a subject kind.
   * Don't use for: whether an event's move was already told (`findEventsToldOfMoveSince`).
   */
  findLeaguesTold(query: { templateKey: EmailTemplateKey; abouts: readonly EmailLeagueSubjectQuery[] }): Promise<Set<string>[]>;
  /**
   * Every email key sent at or after `since` (#1870): how many, the last send, and the last send
   * that still keeps its content, in two grouped reads however many emails there are. A key
   * nothing was sent of is absent. Sent means the transport accepted it, whatever SES said after.
   * A root admin's copy (`adminCopyOfEmailMessageId`) is not a send.
   * Due: a since-window: the sends the email report counts.
   */
  summarizeSentSince(since: Date): Promise<EmailSendSummary[]>;
  /**
   * Each kind of email with an open failure (#4595), newest failure first: FAILED emails with none of
   * their kind, queued after them, sent since. Sent means the transport accepted it, so a bounce or a
   * complaint is a send and never a failure. A root admin's copy is neither. Three reads however many
   * emails failed, one when none did.
   * Cases:
   * - open: a kind whose newest failures no later email of it followed, with how many and the newest error
   * - leaves-others: a kind a later email of it was sent of, a failure before the last send, a bounced, skipped or queued email, and a root admin's copy are not in it
   *
   * Don't use for: how many kinds there are, the Findings count (`countKindsWithOpenFailure`).
   */
  findKindsWithOpenFailure(): Promise<FailedEmailKind[]>;
  /**
   * How many kinds of email have an open failure (#4595), as `findKindsWithOpenFailure` judges one:
   * what the Findings count reads, without the failures. Two reads, one when none failed.
   * Cases:
   * - open: a kind whose newest failure no later email of it followed is counted once
   * - leaves-others: a kind a later email of it was sent of, and one that only bounced, are not counted
   *
   * Don't use for: the failures themselves (`findKindsWithOpenFailure`).
   */
  countKindsWithOpenFailure(): Promise<number>;
  /**
   * The newest email of `templateKey` sent at or after `since` that still keeps its subject and
   * bodies (#1870), or undefined. Never a root admin's copy.
   * Due: a since-window: the latest send of a template the preview reads.
   */
  findLatestSentWithContent(templateKey: EmailTemplateKey, since: Date): Promise<SentEmailContent | undefined>;
  /**
   * How many emails of `templateKeys` are recorded from the league at or after `since` (#4628),
   * queued, sent or skipped alike: what the day's invitation limit counts.
   * Due: a since-window: the emails recorded since the day began.
   * Don't use for: what went out of each email across the platform (`summarizeSentSince`).
   */
  countRecordedByLeagueSince(query: { leagueId: string; templateKeys: readonly EmailTemplateKey[]; since: Date }): Promise<number>;
  /** Where each invitation's latest email of `templateKey` stands, by invitation id. */
  findLatestStateByInvitations(
    invitationIds: string[],
    templateKey: EmailTemplateKey,
  ): Promise<Map<string, EmailMessageState>>;
}

/**
 * The sender's side of the outbox: claim what is due, and record how each try ended. It is the part
 * a different queue would replace; the record stays (`EmailMessageRepository`). The composition root
 * hands it to the email sender only.
 */
export interface EmailMessageDelivery {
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
  /*
   * Each outcome mark is fenced to the claim that tried the send (#3021): it writes only while the
   * email is still SENDING on that claim's attempt, and resolves to whether it did. A sender whose
   * claim lapsed was overtaken by another claim, so its late mark writes nothing over the newer
   * claim's outcome (a late retry would put a SENT email back in the queue and send it twice).
   */
  /** SENT. `clearContent` also clears the subject and bodies at once (an email carrying a secret). */
  markSent(claim: EmailMessageClaim, sent: { providerMessageId?: string; sentAt: Date; clearContent: boolean }): Promise<boolean>;
  /** Back to QUEUED, due at `nextAttemptAt`, keeping the error of the try that failed. */
  markRetry(claim: EmailMessageClaim, retry: { nextAttemptAt: Date; error: string }): Promise<boolean>;
  /** Back to QUEUED, due at `nextAttemptAt`, with the try not counted: the transport was busy. */
  markThrottled(claim: EmailMessageClaim, nextAttemptAt: Date): Promise<boolean>;
  /** SKIPPED for good, with its content cleared: EMAIL_CONFIG switched it off after it was queued. */
  markSkipped(claim: EmailMessageClaim, skipReason: EmailSkipReason): Promise<boolean>;
  /** FAILED for good. `clearContent` as for `markSent`. */
  markFailed(claim: EmailMessageClaim, failed: { error: string; clearContent: boolean }): Promise<boolean>;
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
  /**
   * The categories the user turned off, for their email preferences page.
   * Don't use for: deciding one send (`isOptedOut`) or a batch's recipients (`findOptedOutUsers`).
   */
  findByUser(userId: string): Promise<OptionalEmailCategory[]>;
  /**
   * Whether the user turned this category off, for the email service deciding one send.
   * Don't use for: a batch of recipients (`findOptedOutUsers`).
   */
  isOptedOut(userId: string, category: OptionalEmailCategory): Promise<boolean>;
  /** Which of the users turned the category off, in one read (#1173). */
  findOptedOutUsers(userIds: readonly string[], category: OptionalEmailCategory): Promise<Set<string>>;
  /** Turns the category off (`optedOut` true) or back on; repeating either changes nothing. */
  setOptedOut(userId: string, category: OptionalEmailCategory, optedOut: boolean): Promise<void>;
}
