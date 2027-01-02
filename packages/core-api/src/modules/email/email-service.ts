/**
 * The one way core-api sends a system email (#844): `emailService.send(templateKey, input)`, or
 * `sendMany(templateKey, inputs)` for many people at once (#1173).
 * It checks EMAIL_CONFIG and who may be emailed here, renders the template for the recipient,
 * picks the sender (the league's address for a league email, the app's otherwise) and records
 * the email in the outbox, queued for the sender or skipped with the reason. Callers never
 * render or call a transport themselves.
 */

import type { Clock } from '../../core/clock';
import { easternDateOf, easternDayBounds } from '../../core/eastern-day';
import type { FastifyBaseLogger } from 'fastify';
import type { EmailConfig } from '@poolmaster/shared/dto';
import type {
  EmailMessageRecord,
  EmailMessageRecordState,
  EmailMessageRepository,
  EmailMessageState,
  EmailOptOutRepository,
  EmailSuppressionRepository,
  EmailTemplateDefinitionReader,
  SentEmailContent,
} from '@poolmaster/shared/db';
import {
  CodedError,
  DEFAULT_DISPLAY_LOCALE,
  displayTimeZoneOf,
  EmailMessageStatus,
  EmailSkipReason,
  EmailTemplateKey,
  englishLocaleFor,
  isKnownLocale,
  isOptionalEmailCategory,
  TimeFormat,
  emailSubjectContestId,
  emailSubjectEntryId,
  emailSubjectLeagueId,
  NO_EMAIL_SUBJECT,
  invitationEmailsLeft,
  invitationSendRefusalOf,
  type InvitationSendRefusal,
  type EmailLeagueSubjectQuery,
  type EmailMessage,
  type EmailSubject,
  type LeaguePlan,
  type OptionalEmailCategory,
  type User,
  type EmailTemplateScope,
  type EmailTemplateScopeOf,
  itemAt,
  RESERVED_LEAGUE_CODES
} from '@poolmaster/shared/domain';
import type { EmailAboutInput, EmailSubjectByTemplate } from './email-subjects';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { domainOf, emailSwitchedOffReason, mayReceive } from './email-settings';
import type { MailAddress, MailDeliveryProviderName } from './mail-delivery';
import {
  PLATFORM_SENDER_NAME,
  renderSystemEmailTemplate,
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
}

type LeagueOf<Key extends SystemEmailTemplateKey> =
  EmailTemplateScopeOf<Key> extends typeof EmailTemplateScope.LEAGUE
    ? { league: EmailLeague }
    : { league?: never };

export type EmailSendInput<Key extends SystemEmailTemplateKey> = {
  to: EmailRecipient;
  data: SystemEmailTemplateDataByKey[Key];
  refs?: EmailRefs;
} & EmailAboutInput<Key> & LeagueOf<Key>;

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
  /** What each system email is (#4441). */
  emailTemplateDefinitions: Pick<EmailTemplateDefinitionReader, 'definitionOf' | 'allDefinitions'>;
  messages: Pick<EmailMessageRepository, 'record' | 'recordMany' | 'findTold' | 'findLeaguesTold' | 'findLatestStateByInvitations' | 'countRecordedByLeagueSince'>;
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
  now: Clock;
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
    const skipped = emailSwitchedOffReason(config, this.options.emailTemplateDefinitions.definitionOf(source.templateKey))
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
        dueAt: this.options.now(),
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
   * is recorded then. The rows are written in the caller's unit of work, with the rows they are
   * about (#1357).
   */
  async sendMany<Key extends SystemEmailTemplateKey>(
    templateKey: Key,
    inputs: readonly EmailSendInput<Key>[],
  ): Promise<EmailMessageRecordState[]> {
    if (inputs.length === 0) return [];
    const config = this.options.readConfig();
    const emails = inputs.map((input) => this.prepare(templateKey, input, config));
    const reachable = emails.filter((email) => email.skipped === undefined);
    const category = this.optionalCategoryOf(templateKey);
    const userIds = category === undefined ? [] : reachable.flatMap((email) => email.recipient.recipientUserId ?? []);
    const [suppressed, optedOut] = await Promise.all([
      reachable.length === 0
        ? new Set<string>()
        : this.options.suppressions.findSuppressedEmails(reachable.map((email) => email.recipient.recipientEmail)),
      category === undefined || userIds.length === 0 ? new Set<string>() : this.options.optOuts.findOptedOutUsers(userIds, category),
    ]);
    const records = emails.map((email, index) => this.recordOf(templateKey, itemAt(inputs, index, 'email input'), email, email.skipped
      ?? (suppressed.has(email.recipient.recipientEmail.toLowerCase()) ? EmailSkipReason.SUPPRESSED : undefined)
      ?? (email.recipient.recipientUserId !== undefined && optedOut.has(email.recipient.recipientUserId) ? EmailSkipReason.OPTED_OUT : undefined)));
    const states = await this.options.messages.recordMany(records);
    states.forEach((state, index) => this.logRecorded(itemAt(emails, index, 'email').refs, state, state.created));
    if (states.some((state) => state.created && state.status === EmailMessageStatus.QUEUED)) this.options.onQueued?.();
    return states;
  }

  /** What one email is before any query: its refs, its outbox row's addressing, and a skip known already. */
  private prepare<Key extends SystemEmailTemplateKey>(templateKey: Key, input: EmailSendInput<Key>, config: EmailConfig): PreparedEmail {
    const league: EmailLeague | undefined = input.league;
    const about: EmailSubject = input.about;
    // A subject's league, contest and entry are its email's own, written from the one value.
    const refs = {
      templateKey,
      leagueId: scopeOf('league', emailSubjectLeagueId(about), league?.id),
      contestId: scopeOf('contest', emailSubjectContestId(about), input.refs?.contestId),
      entryId: scopeOf('entry', emailSubjectEntryId(about), input.refs?.entryId),
      invitationId: input.refs?.invitationId,
    };
    const address = input.to.email.trim();
    const from = this.senderFor(league);
    return {
      refs,
      recipient: {
        ...refs,
        about,
        recipientUserId: input.to.userId,
        recipientEmail: address,
        fromName: from.name,
        fromAddress: from.address,
      },
      skipped: emailSwitchedOffReason(config, this.options.emailTemplateDefinitions.definitionOf<SystemEmailTemplateKey>(templateKey))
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
      dueAt: this.options.now(),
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
   * Whether an email of `templateKey` is already recorded about each of `abouts` (#1169, #2418), in
   * the order given: for anyone, sent or skipped. A clock-driven email whose moment stays due for a
   * while asks it, to do the work that goes with queueing it only once.
   */
  async toldAbout<Key extends SystemEmailTemplateKey>(templateKey: Key, abouts: readonly EmailSubjectByTemplate[Key][]): Promise<boolean[]> {
    return abouts.length === 0 ? [] : this.options.messages.findTold({ templateKey, abouts });
  }

  /**
   * The leagues an email of `templateKey` is already recorded from about each of `abouts`, a
   * league's subject without its league (#1169, #2418), in the order given: for anyone, sent or
   * skipped. An email every league sends about one subject, such as an event coming up, asks it to
   * tell each league once.
   */
  async leaguesToldAbout(templateKey: SystemEmailTemplateKey, abouts: readonly EmailLeagueSubjectQuery[]): Promise<Set<string>[]> {
    return abouts.length === 0 ? [] : this.options.messages.findLeaguesTold({ templateKey, abouts });
  }

  /**
   * Whether the league's plan has the email's plan feature, checked as the email is recorded, so
   * a plan change applies to the next email. An email with no feature is always sent.
   */
  private inPlan(templateKey: SystemEmailTemplateKey, league: EmailLeague | undefined): boolean {
    const { planFeature: feature } = this.options.emailTemplateDefinitions.definitionOf(templateKey);
    if (feature === null || league === undefined) return true;
    // No email's feature is one a league switch takes away (#2667, a unit test holds it), so the
    // plan alone answers, and an email league needs no switches.
    return this.options.planEntitlements.forPlan(league.plan).features.has(feature);
  }

  /** The email's category when a member can turn it off, else undefined. */
  private optionalCategoryOf(templateKey: SystemEmailTemplateKey): OptionalEmailCategory | undefined {
    const { category } = this.options.emailTemplateDefinitions.definitionOf(templateKey);
    return isOptionalEmailCategory(category) ? category : undefined;
  }

  /** Whether the recipient turned off the category this email sits in; only users can. */
  private async optedOut(templateKey: SystemEmailTemplateKey, userId: string | undefined): Promise<boolean> {
    const category = this.optionalCategoryOf(templateKey);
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
    const category = this.optionalCategoryOf(templateKey);
    if (category === undefined || userId === undefined) return undefined;
    const token = encodeURIComponent(this.options.unsubscribe.tokens.issue({ userId, category }));
    const base = this.options.unsubscribe.appBaseUrl;
    return {
      pageUrl: `${base}${UNSUBSCRIBE_PAGE_PATH}?token=${token}`,
      oneClickUrl: `${base}${ONE_CLICK_UNSUBSCRIBE_PATH}?token=${token}`,
    };
  }

  /**
   * Refuses, 409 LEAGUE_INVITATION_DAILY_LIMIT_REACHED, a send of `sending` invitation emails that
   * would take the league past the most it may send in a day (#4628), its details saying how many
   * are left. Ask it behind the league's row lock (`lockLeague`), in the unit of work that records
   * the emails, so two sends at once cannot both take the last place.
   */
  async requireInvitationEmailsLeft(leagueId: string, sending: number): Promise<void> {
    const leftToday = await this.invitationEmailsLeftToday(leagueId);
    if (invitationSendRefusalOf(leftToday, sending) === null) return;
    throw new CodedError('LEAGUE_INVITATION_DAILY_LIMIT_REACHED', `League ${leagueId} asked to send ${String(sending)} invitation emails with ${String(leftToday)} left today`, { leftToday });
  }

  /** Why the league can send no more invitation emails now, or null while it can send one: what its invitation lists state (#4628). */
  async invitationSendRefusal(leagueId: string): Promise<InvitationSendRefusal | null> {
    return invitationSendRefusalOf(await this.invitationEmailsLeftToday(leagueId), 1);
  }

  /** How many more invitation emails the league may send today, US Eastern time, counted from the emails recorded since the day began. */
  private async invitationEmailsLeftToday(leagueId: string): Promise<number> {
    return invitationEmailsLeft(await this.options.messages.countRecordedByLeagueSince({
      leagueId,
      templateKeys: this.options.emailTemplateDefinitions.allDefinitions()
        .filter((definition) => definition.countsTowardsInvitationLimit)
        .map((definition) => definition.code),
      since: easternDayBounds(easternDateOf(this.options.now())).from,
    }));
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
    const displayTimeZone = displayTimeZoneOf(timeZone);
    if (!timeZone || displayTimeZone === timeZone) return displayTimeZone;
    this.options.logger?.warn({
      action: 'email.send.unknownTimeZone',
      data: { timeZone, ...logRefs(metadata) },
    }, 'Recipient time zone is unknown; showing dates in US Eastern');
    return displayTimeZone;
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

/** The ports the queueing service reads and writes: the outbox's own, or a test's in-memory ones. */
type EmailServicePorts = {
  readonly emailMessages: EmailServiceOptions['messages'];
  readonly emailSuppressions: EmailServiceOptions['suppressions'];
  readonly emailOptOuts: EmailServiceOptions['optOuts'];
  readonly emailTemplateDefinitions: EmailServiceOptions['emailTemplateDefinitions'];
};

/**
 * The service every email is queued through, over its ports (#3307): the outbox builds the app's,
 * and a test builds its own the same way over in-memory ports.
 */
export function createEmailService(ports: EmailServicePorts, options: Omit<EmailServiceOptions, 'messages' | 'suppressions' | 'optOuts' | 'emailTemplateDefinitions'>): EmailService {
  return new EmailService({ ...options, messages: ports.emailMessages, suppressions: ports.emailSuppressions, optOuts: ports.emailOptOuts, emailTemplateDefinitions: ports.emailTemplateDefinitions });
}
