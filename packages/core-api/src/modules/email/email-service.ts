/**
 * The one way core-api sends a system email (#844): `emailService.send(templateKey, input)`, or
 * `sendMany(templateKey, inputs)` for many people at once (#1173).
 * It checks EMAIL_CONFIG and who may be emailed here, renders the template for the recipient,
 * picks the sender (the league's address for a league email, the app's otherwise) and records
 * the email in the outbox, queued for the sender or skipped with the reason. Callers never
 * render or call a transport themselves.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { EmailConfig } from '@poolmaster/shared/dto';
import type {
  EmailMessageRecord,
  EmailMessageRecordState,
  EmailMessageRepository,
  EmailMessageState,
  EmailOptOutRepository,
  EmailSuppressionRepository,
  SentEmailContent,
} from '@poolmaster/shared/db';
import {
  DEFAULT_DISPLAY_LOCALE,
  DEFAULT_DISPLAY_TIME_ZONE,
  EmailMessageStatus,
  EmailSkipReason,
  EmailTemplateKey,
  englishLocaleFor,
  isKnownLocale,
  isKnownTimeZone,
  isOptionalEmailCategory,
  TimeFormat,
  ContestEventChangeKind,
  emailRecipientKey,
  emailSubjectContestId,
  emailSubjectEntryId,
  emailSubjectLeagueId,
  NO_EMAIL_SUBJECT,
  type EmailMessage,
  type LeaguePlan,
  type OptionalEmailCategory,
  type User,
} from '@poolmaster/shared/domain';
import type { EmailAboutInput } from './email-subjects';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { domainOf, emailSwitchedOffReason, mayReceive } from './email-settings';
import type { MailAddress, MailDeliveryProviderName } from './mail-delivery';
import {
  EMAIL_TEMPLATES,
  PLATFORM_SENDER_NAME,
  renderSystemEmailTemplate,
  type EmailTemplateScope,
  type EmailTemplateScopeByKey,
  type SystemEmailTemplateDataByKey,
  type SystemEmailTemplateKey,
} from './system-email-templates';
import type { UnsubscribeTokens } from './unsubscribe-tokens';

/** The person an email goes to. */
export interface EmailRecipient {
  email: string;
  /** Their account, when they have one; an invite goes to an address with none yet. */
  userId?: string;
  /** The recipient's IANA time zone, when they have one; dates are shown in US Eastern otherwise. */
  timeZone?: string | null;
  /** The recipient's locale, when they have one; dates are written en-US otherwise. */
  locale?: string | null;
  /** The recipient's clock, when they chose one; the locale's own otherwise. */
  timeFormat?: TimeFormat | null;
}

/** A member as an email recipient: their address, account and how they read dates. */
export function emailRecipientOf(user: Pick<User, 'id' | 'email' | 'timezone' | 'locale' | 'timeFormat'>): EmailRecipient {
  return {
    email: user.email,
    userId: user.id,
    timeZone: user.timezone,
    locale: user.locale,
    timeFormat: user.timeFormat,
  };
}

/**
 * The league a league email is about: it comes from this league's address, in its name, and is
 * sent only when the plan the league is on has the email's plan feature.
 */
export interface EmailLeague {
  id: string;
  name: string;
  leagueCode: string;
  plan: LeaguePlan;
}

/** What else the email is about, for the log and the outbox row. */
export interface EmailRefs {
  contestId?: string;
  entryId?: string;
  invitationId?: string;
  /**
   * A CONTEST_EVENT_CHANGED email's event and what happened to it (#1735), recorded on its row; a
   * move records the start members are told, which the events sync compares with the event's.
   */
  eventChange?:
    | { sportEventId: string; kind: typeof ContestEventChangeKind.RESCHEDULED; startsAt: Date }
    | { sportEventId: string; kind: Exclude<ContestEventChangeKind, typeof ContestEventChangeKind.RESCHEDULED> };
}

type LeagueOf<Key extends SystemEmailTemplateKey> =
  EmailTemplateScopeByKey[Key] extends typeof EmailTemplateScope.LEAGUE
    ? { league: EmailLeague }
    : { league?: never };

export type EmailSendInput<Key extends SystemEmailTemplateKey> = {
  to: EmailRecipient;
  data: SystemEmailTemplateDataByKey[Key];
  refs?: EmailRefs;
} & EmailAboutInput<Key> & LeagueOf<Key>;

/**
 * League codes that are role addresses (RFC 2142 and common practice). A league can't take one,
 * since its email would come from that address.
 */
export const RESERVED_LEAGUE_CODES: ReadonlySet<string> = new Set([
  'NOREPLY',
  'POSTMASTER',
  'ABUSE',
  'ADMIN',
  'SUPPORT',
  'SECURITY',
  'BOUNCE',
  'HOSTMASTER',
  'WEBMASTER',
]);

/** Where an email's "Stop these emails" page and one-click unsubscribe live (#844 slice 5). */
export const UNSUBSCRIBE_PAGE_PATH = '/email/unsubscribe';
export const ONE_CLICK_UNSUBSCRIBE_PATH = '/api/v1/email/unsubscribe';

/** One email worked out before any query: refs for the log, the outbox row's addressing, a skip known already. */
interface PreparedEmail {
  refs: { templateKey: SystemEmailTemplateKey } & EmailRefs & { leagueId?: string };
  recipient: Omit<EmailMessageRecord, 'status' | 'skipReason' | 'subject' | 'textBody' | 'htmlBody' | 'listUnsubscribeUrl' | 'dueAt'>;
  skipped: EmailSkipReason | undefined;
}

export interface EmailServiceOptions {
  messages: Pick<EmailMessageRepository, 'record' | 'recordMany' | 'existsForContest' | 'findLeagueIdsByNotice' | 'findLatestStateByInvitations'>;
  /** Addresses that bounced for good or complained: their email is skipped, not queued. */
  suppressions: Pick<EmailSuppressionRepository, 'findByEmail' | 'findSuppressedEmails'>;
  /** Categories each user turned off: their email in one is skipped, not queued. */
  optOuts: Pick<EmailOptOutRepository, 'isOptedOut' | 'findOptedOutUsers'>;
  /** Signs the unsubscribe links an email a member can turn off carries, under `appBaseUrl`. */
  unsubscribe: { tokens: UnsubscribeTokens; appBaseUrl: string };
  /** Which transport sends: reserved domains are skipped only on SES. */
  providerName: MailDeliveryProviderName;
  readConfig: () => EmailConfig;
  /** What each plan has (#948): a league email whose plan feature the league's plan lacks is skipped. */
  planEntitlements: Pick<PlanEntitlementsService, 'forPlan'>;
  /** The environment's `noreply@` address. League addresses share its domain. */
  senderAddress: string;
  /** Called once an email is queued, to wake the sender. */
  onQueued?: () => void;
  logger?: FastifyBaseLogger;
  now?: () => Date;
}

/** The one way core-api sends a system email; never render or send one any other way. */
export class EmailService {
  private readonly sendingDomain: string;

  constructor(private readonly options: EmailServiceOptions) {
    this.sendingDomain = domainOf(options.senderAddress);
  }

  /**
   * Records one email to one person: queued with its content, or skipped, logged with ids only
   * (never the body or the address), when it is switched off or the recipient may not be emailed
   * here. An email already recorded under the same key is returned as it stands and not queued
   * again. A failed write is thrown for the caller to handle.
   */
  async send<Key extends SystemEmailTemplateKey>(
    templateKey: Key,
    input: EmailSendInput<Key>,
  ): Promise<EmailMessage> {
    const email = this.prepare(templateKey, input, this.options.readConfig());
    const skipped = email.skipped
      ?? (await this.options.suppressions.findByEmail(email.recipient.recipientEmail) ? EmailSkipReason.SUPPRESSED : undefined)
      ?? (await this.optedOut(templateKey, input.to.userId) ? EmailSkipReason.OPTED_OUT : undefined);
    const { message, created } = await this.options.messages.record(this.recordOf(templateKey, input, email, skipped));
    this.logRecorded(email.refs, message, created);
    if (created && message.status === EmailMessageStatus.QUEUED) this.options.onQueued?.();
    return message;
  }

  /**
   * Records a copy of an email already sent, to one person (#1870): the root admin's "Send me
   * this email" on the Notifications page. Same template, sender, subject and bodies; no
   * unsubscribe header, and nothing it is about, so no sweep counts it as telling a league or a
   * contest. It obeys what every email of its template obeys before it is queued (the overall
   * switch, its own switch, "Only send to", the suppression list) but not the league plan or the
   * original recipient's opt-outs, which are about the person it first went to. Each press is
   * its own email, recorded as a copy of `source` so the Notifications page never counts
   * it as a send. `source` must already be without the first recipient's links (`withoutMemberLinks`).
   */
  async sendCopy(source: SentEmailContent, to: EmailRecipient): Promise<EmailMessage> {
    const config = this.options.readConfig();
    const address = to.email.trim();
    const refs = { templateKey: source.templateKey };
    // A copy is about nothing (NONE): each press is its own email, never refused as a repeat.
    const recipient = {
      templateKey: source.templateKey,
      about: NO_EMAIL_SUBJECT,
      adminCopyOfEmailMessageId: source.id,
      recipientUserId: to.userId,
      recipientEmail: address,
      fromName: source.fromName,
      fromAddress: source.fromAddress,
    };
    const skipped = emailSwitchedOffReason(config, source.templateKey)
      ?? (mayReceive(address, config, this.options.providerName) ? undefined : EmailSkipReason.NOT_ALLOWED_IN_ENVIRONMENT)
      ?? (await this.options.suppressions.findByEmail(address) ? EmailSkipReason.SUPPRESSED : undefined);
    const record: EmailMessageRecord = skipped
      ? { ...recipient, status: EmailMessageStatus.SKIPPED, skipReason: skipped }
      : {
        ...recipient,
        status: EmailMessageStatus.QUEUED,
        subject: source.subject,
        textBody: source.textBody,
        htmlBody: source.htmlBody,
        dueAt: this.options.now?.() ?? new Date(),
      };
    const { message, created } = await this.options.messages.record(record);
    this.logRecorded(refs, message, created);
    if (created && message.status === EmailMessageStatus.QUEUED) this.options.onQueued?.();
    return message;
  }

  /**
   * `send` for many people at once (#1173), in about four queries however many there are: one
   * read of the suppressed addresses, one of who turned the email's category off, and one write
   * of every email, without reading the rows back. Answers each email's id and where it stands,
   * in the order given. A failed read or write is thrown for the caller to handle, and nothing
   * is recorded then.
   *
   * `record` writes the outbox rows instead of this service's outbox, for a caller that writes
   * them in a transaction with the rows they are about (#1357). The sender is woken once it
   * resolves, after that transaction has committed.
   */
  async sendMany<Key extends SystemEmailTemplateKey>(
    templateKey: Key,
    inputs: readonly EmailSendInput<Key>[],
    record: (records: readonly EmailMessageRecord[]) => Promise<EmailMessageRecordState[]> = (records) => this.options.messages.recordMany(records),
  ): Promise<EmailMessageRecordState[]> {
    if (inputs.length === 0) return [];
    const config = this.options.readConfig();
    const emails = inputs.map((input) => this.prepare(templateKey, input, config));
    const reachable = emails.filter((email) => email.skipped === undefined);
    const category = optionalCategoryOf(templateKey);
    const userIds = category === undefined ? [] : reachable.flatMap((email) => email.recipient.recipientUserId ?? []);
    const [suppressed, optedOut] = await Promise.all([
      reachable.length === 0
        ? new Set<string>()
        : this.options.suppressions.findSuppressedEmails(reachable.map((email) => email.recipient.recipientEmail)),
      category === undefined || userIds.length === 0 ? new Set<string>() : this.options.optOuts.findOptedOutUsers(userIds, category),
    ]);
    const records = emails.map((email, index) => this.recordOf(templateKey, inputs[index], email, email.skipped
      ?? (suppressed.has(email.recipient.recipientEmail.toLowerCase()) ? EmailSkipReason.SUPPRESSED : undefined)
      ?? (email.recipient.recipientUserId !== undefined && optedOut.has(email.recipient.recipientUserId) ? EmailSkipReason.OPTED_OUT : undefined)));
    const states = await record(records);
    states.forEach((state, index) => this.logRecorded(emails[index].refs, state, state.created));
    if (states.some((state) => state.created && state.status === EmailMessageStatus.QUEUED)) this.options.onQueued?.();
    return states;
  }

  /** What one email is before any query: its refs, its outbox row's addressing, and a skip known already. */
  private prepare<Key extends SystemEmailTemplateKey>(templateKey: Key, input: EmailSendInput<Key>, config: EmailConfig): PreparedEmail {
    const league: EmailLeague | undefined = input.league;
    const about = typeof input.about === 'string' ? NO_EMAIL_SUBJECT : input.about;
    // A subject's league, contest and entry are its email's own, written from the one value.
    const refs = {
      templateKey,
      leagueId: scopeOf('league', emailSubjectLeagueId(about), league?.id),
      contestId: scopeOf('contest', emailSubjectContestId(about), input.refs?.contestId),
      entryId: scopeOf('entry', emailSubjectEntryId(about), input.refs?.entryId),
      invitationId: input.refs?.invitationId,
    };
    const address = input.to.email.trim();
    const recipientKey = emailRecipientKey({ userId: input.to.userId, email: address });
    const from = this.senderFor(league);
    return {
      refs,
      recipient: {
        ...refs,
        about,
        recipientUserId: input.to.userId,
        recipientEmail: address,
        // PENDING REFACTOR #2418: only a template not typed yet builds a key.
        idempotencyKey: typeof input.about === 'string' ? `${idempotencyKeyPrefix(templateKey, input.about)}${recipientKey}` : undefined,
        noticeAbout: input.noticeAbout,
        sportEventId: input.refs?.eventChange?.sportEventId,
        eventChangeKind: input.refs?.eventChange?.kind,
        eventStartsAt: input.refs?.eventChange?.kind === ContestEventChangeKind.RESCHEDULED ? input.refs.eventChange.startsAt : undefined,
        fromName: from.name,
        fromAddress: from.address,
      },
      skipped: emailSwitchedOffReason(config, templateKey)
        ?? (this.inPlan(templateKey, league) ? undefined : EmailSkipReason.NOT_IN_PLAN)
        ?? (mayReceive(address, config, this.options.providerName) ? undefined : EmailSkipReason.NOT_ALLOWED_IN_ENVIRONMENT),
    };
  }

  /** The outbox row: skipped with the reason, or queued with the email rendered for the recipient. */
  private recordOf<Key extends SystemEmailTemplateKey>(
    templateKey: Key,
    input: EmailSendInput<Key>,
    { refs, recipient }: PreparedEmail,
    skipped: EmailSkipReason | undefined,
  ): EmailMessageRecord {
    if (skipped) return { ...recipient, status: EmailMessageStatus.SKIPPED, skipReason: skipped };
    const unsubscribe = this.unsubscribeLinks(templateKey, input.to.userId);
    const content = renderSystemEmailTemplate(templateKey, input.data, {
      timeZone: this.resolveTimeZone(input.to.timeZone, refs),
      locale: this.resolveLocale(input.to.locale, refs),
      language: input.to.locale && isKnownLocale(input.to.locale) ? input.to.locale : undefined,
      hour12: input.to.timeFormat ? input.to.timeFormat === TimeFormat.TWELVE_HOUR : undefined,
      unsubscribeUrl: unsubscribe?.pageUrl,
    });
    return {
      ...recipient,
      status: EmailMessageStatus.QUEUED,
      subject: content.subject,
      textBody: content.text,
      htmlBody: content.html,
      listUnsubscribeUrl: unsubscribe?.oneClickUrl,
      dueAt: this.options.now?.() ?? new Date(),
    };
  }

  private logRecorded(refs: PreparedEmail['refs'], state: EmailMessageState, created: boolean): void {
    if (!created) {
      if (state.status === EmailMessageStatus.SKIPPED) return;
      // Debug: a scheduler sweep records a due email again on every pass until its time is past.
      this.options.logger?.debug({ action: 'email.send.duplicate', data: logRefs(refs) }, 'Email already recorded; not queued again');
    } else if (state.status === EmailMessageStatus.SKIPPED && state.skipReason) {
      this.options.logger?.info({
        action: 'email.send.skip',
        data: { reason: state.skipReason, ...logRefs(refs) },
      }, 'Skipped sending email; the reason code is in data.reason');
    } else {
      this.options.logger?.info({ action: 'email.send.queued', data: logRefs(refs) }, 'Queued email');
    }
  }

  /**
   * Whether an email of `templateKey` with the notice subject `noticeAbout` is already recorded for
   * anyone in the contest, sent or skipped. A clock-driven email whose moment stays due for a while
   * asks it, to do the work that goes with queueing it only once.
   */
  async hasRecordedForContest(templateKey: SystemEmailTemplateKey, contestId: string, noticeAbout: string): Promise<boolean> {
    return this.options.messages.existsForContest({ contestId, templateKey, noticeAbout });
  }

  /**
   * The leagues an email of `templateKey` is already recorded from, by notice subject (#1169), for
   * anyone, sent or skipped, in one exact read. An email every league sends about one subject, such
   * as an event coming up, asks it to tell each league once.
   */
  async leaguesRecordedAbout(templateKey: SystemEmailTemplateKey, noticeAbouts: readonly string[]): Promise<Map<string, Set<string>>> {
    return this.options.messages.findLeagueIdsByNotice({ templateKey, noticeAbouts });
  }

  /**
   * Whether the league's plan has the email's plan feature, checked as the email is recorded, so
   * a plan change applies to the next email. An email with no feature is always sent.
   */
  private inPlan(templateKey: SystemEmailTemplateKey, league: EmailLeague | undefined): boolean {
    const feature = EMAIL_TEMPLATES[templateKey].planFeature;
    if (feature === null || league === undefined) return true;
    return this.options.planEntitlements.forPlan(league.plan).features.has(feature);
  }

  /** Whether the recipient turned off the category this email sits in; only users can. */
  private async optedOut(templateKey: SystemEmailTemplateKey, userId: string | undefined): Promise<boolean> {
    const category = optionalCategoryOf(templateKey);
    return category !== undefined && userId !== undefined && this.options.optOuts.isOptedOut(userId, category);
  }

  /**
   * The links an email a member can turn off carries: the "Stop these emails" page in its footer,
   * and the one-click address for its List-Unsubscribe header (RFC 8058). None on the rest.
   */
  private unsubscribeLinks(
    templateKey: SystemEmailTemplateKey,
    userId: string | undefined,
  ): { pageUrl: string; oneClickUrl: string } | undefined {
    const category = optionalCategoryOf(templateKey);
    if (category === undefined || userId === undefined) return undefined;
    const token = encodeURIComponent(this.options.unsubscribe.tokens.issue({ userId, category }));
    const base = this.options.unsubscribe.appBaseUrl;
    return {
      pageUrl: `${base}${UNSUBSCRIBE_PAGE_PATH}?token=${token}`,
      oneClickUrl: `${base}${ONE_CLICK_UNSUBSCRIBE_PATH}?token=${token}`,
    };
  }

  /** Where each invitation's latest invite email stands, by invitation id. */
  latestInviteStateByInvitation(invitationIds: string[]): Promise<Map<string, EmailMessageState>> {
    return this.options.messages.findLatestStateByInvitations(invitationIds, EmailTemplateKey.LEAGUE_MEMBER_INVITE);
  }

  /**
   * A league email comes from `<league code>@<sending domain>` in the league's name; nothing
   * receives mail there. A league whose code is a role address (one created before codes were
   * reserved) sends from the `noreply@` address instead, still in its name.
   */
  private senderFor(league: EmailLeague | undefined): MailAddress {
    if (!league) {
      return { name: PLATFORM_SENDER_NAME, address: this.options.senderAddress };
    }
    const code = league.leagueCode.toUpperCase();
    return {
      name: league.name,
      address: RESERVED_LEAGUE_CODES.has(code)
        ? this.options.senderAddress
        : `${code.toLowerCase()}@${this.sendingDomain}`,
    };
  }

  /**
   * The recipient's time zone, or US Eastern when they have none. A stored zone the runtime
   * doesn't know (saved before signup and preferences checked zones) is logged and shown as US
   * Eastern rather than failing the email.
   */
  private resolveTimeZone(timeZone: string | null | undefined, metadata: Parameters<typeof logRefs>[0]): string {
    if (!timeZone) return DEFAULT_DISPLAY_TIME_ZONE;
    if (isKnownTimeZone(timeZone)) return timeZone;
    this.options.logger?.warn({
      action: 'email.send.unknownTimeZone',
      data: { timeZone, ...logRefs(metadata) },
    }, 'Recipient time zone is unknown; showing dates in US Eastern');
    return DEFAULT_DISPLAY_TIME_ZONE;
  }

  /**
   * The locale the recipient's dates are written in: English in their locale's region (#1088), or
   * en-US when they have none. A stored locale that isn't a language tag is logged and shown as
   * en-US rather than failing the email.
   */
  private resolveLocale(locale: string | null | undefined, metadata: Parameters<typeof logRefs>[0]): string {
    if (!locale) return DEFAULT_DISPLAY_LOCALE;
    if (isKnownLocale(locale)) return englishLocaleFor(locale);
    this.options.logger?.warn({
      action: 'email.send.unknownLocale',
      data: { locale, ...logRefs(metadata) },
    }, 'Recipient locale is unknown; writing dates in en-US');
    return DEFAULT_DISPLAY_LOCALE;
  }
}

function logRefs(metadata: { templateKey: string } & EmailRefs & { leagueId?: string }) {
  return {
    templateKey: metadata.templateKey,
    leagueId: metadata.leagueId ?? null,
    contestId: metadata.contestId ?? null,
    entryId: metadata.entryId ?? null,
    invitationId: metadata.invitationId ?? null,
  };
}

function optionalCategoryOf(templateKey: SystemEmailTemplateKey): OptionalEmailCategory | undefined {
  const category = EMAIL_TEMPLATES[templateKey].category;
  return isOptionalEmailCategory(category) ? category : undefined;
}

/**
 * An email's league, contest or entry: its subject's when it has one, which must be the one the
 * send names too, else the one the send names.
 */
function scopeOf(what: string, ofSubject: string | undefined, named: string | undefined): string | undefined {
  if (ofSubject !== undefined && named !== undefined && ofSubject !== named) {
    throw new Error(`An email's subject is about another ${what} than the email`);
  }
  return ofSubject ?? named;
}

/** What every idempotency key of one email about one subject starts with; the recipient follows. */
function idempotencyKeyPrefix(templateKey: SystemEmailTemplateKey, about: string): string {
  return `${templateKey}:${about}:`;
}
