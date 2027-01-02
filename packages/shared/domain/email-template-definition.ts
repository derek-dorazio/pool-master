import type { EmailCategory, EmailTemplateKey, EmailTemplateScope, PlanFeature } from '@poolmaster/contract';
// Type only: the list's value is the static adapter's to load.
import type { EMAIL_TEMPLATE_DEFINITIONS } from './static-data/email-template-definition';

/** The facts every system email has. */
interface EmailTemplateFacts<Code extends EmailTemplateKey> {
  /** Which email this is. The key an outbox row, EMAIL_CONFIG and the API hold; never the definition. */
  readonly code: Code;
  /** What the email is, in English, for agents and root admins. Not a display string: no member reads it. */
  readonly description: string;
  /** The group of emails it is in, which says whether a member can turn it off and what its unsubscribe link stops. */
  readonly category: EmailCategory;
  /**
   * The plan feature that sends it (#944), so a league whose plan lacks it gets none; null for
   * an email every league always gets (account, security and membership, root admin notices).
   */
  readonly planFeature: PlanFeature | null;
  /**
   * Whether EMAIL_CONFIG has a switch for this email, under its code. An email without one (an
   * account email such as a password reset) follows only the overall switch.
   */
  readonly settingsSwitch: boolean;
  /**
   * Whether the outbox keeps the email's subject and bodies once it is sent, for as
   * long as the outbox keeps any email's. False
   * for an email that carries a secret, such as a password reset link: the outbox clears it the
   * moment the email is sent or given up on.
   */
  readonly keepsContent: boolean;
  /**
   * How long after it is queued the email may still go out, or null for no limit. Past it the
   * outbox gives up instead of sending or retrying: a password reset is useless once its link
   * has expired. An email with a limit is also claimed ahead of the rest.
   */
  readonly sendWithinMs: number | null;
  /**
   * Whom the email is about. A LEAGUE email comes from that league's address and is sent with the
   * league; a PLATFORM email (account and root admin email) comes from the app.
   */
  readonly scope: EmailTemplateScope;
  /**
   * Whether it is an invitation, which a league may send only so many of in a day
   * (`INVITATION_EMAILS_PER_LEAGUE_DAY_MAX`, #4628): every such email counts towards the one limit,
   * a first send and a resend alike.
   */
  readonly countsTowardsInvitationLimit: boolean;
}

/** The facts only one email has: when it goes out, and how much it shows. Each is required on its own email and absent from the rest. */
interface EmailTemplateOwnFacts {
  readonly EVENT_COMING_UP: {
    /** How many days before the event's start a commissioner hears of it. */
    readonly comingUpDays: number;
  };
  readonly EVENT_READY_FOR_CONTESTS: {
    /** An event that becomes ready within this many days of its start is told; one ready earlier is not news yet. */
    readonly readyDays: number;
  };
  readonly EVENT_WEEKLY_DIGEST: {
    /** How many days from the digest's Monday its events may start. */
    readonly windowDays: number;
    /** How many of those days are the digest's first list, "this week"; the rest are its second. */
    readonly weekDays: number;
  };
  readonly CONTEST_NOT_OPEN: {
    /** How many hours before its entries would close a contest still in draft is told of. */
    readonly hoursBeforeClose: number;
    /** A contest created less than this many hours ago is still being set up, and is left alone. */
    readonly quietHoursAfterCreated: number;
  };
  readonly EVENT_STILL_DRAFT: {
    /** How many days before its start the root admins hear an event is still a draft. */
    readonly daysBefore: number;
  };
  readonly LEAGUE_PLAN_PREVIEW_ENDING: {
    /** How many days before the league's Premium preview ends each reminder goes (#986), most first. */
    readonly reminderDaysBefore: readonly number[];
  };
  readonly CONTEST_ENTRY_REMINDER: {
    /** How many minutes late a reminder may still go; a later one is dropped rather than sent beside the next. */
    readonly graceMinutes: number;
    /** No reminder goes this many hours after the contest opened, as the opening email has just gone. */
    readonly quietHoursAfterOpened: number;
    /** One sent less than this many hours before entries close gives the closing time; further ahead, only its date (Derek, #1039). */
    readonly closingTimeGivenWithinHours: number;
  };
  readonly CONTEST_STANDINGS: {
    /** How many minutes after a round is due its standings may still go. */
    readonly graceMinutes: number;
    /** How many places of the standings the email shows, and all who share the last. */
    readonly leadersShown: number;
  };
  readonly CONTEST_RESULTS: {
    /** How many places of the final standings the email shows, and all who share the last. */
    readonly leadersShown: number;
  };
  readonly LEAGUE_MEMBER_JOINED: {
    /** How many joins a day are told at once; a busy day's rest go together the next day (#903). */
    readonly atOncePerDay: number;
  };
  readonly CONTEST_ENTRY_COMPLETED: {
    /** How many of a bracket's last rounds the receipt lists picks for. */
    readonly bracketRoundsShown: number;
  };
  readonly PASSWORD_RESET: {
    /** How many minutes an emailed reset link works (#847). Short, so a forwarded or leaked link is soon useless. */
    readonly linkMinutes: number;
  };
  readonly EMAIL_CHANGED: {
    /** How many days the "put my address back" link works (#903 A5). Long enough to notice the email after a few days away. */
    readonly undoLinkDays: number;
  };
}

/**
 * What a system email is: one object per `EmailTemplateKey`, holding every fact that is true of
 * the email itself and changes only with a deployment (#4441;
 * `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
 * through a port*). A union on `code`: every email has the shared facts, and one with facts of its
 * own (its lead time, its link's life) has them as required fields, so asking the reader for
 * `EVENT_COMING_UP` answers `comingUpDays` and no other email's code compiles there.
 *
 * Not here: how an email is drawn, which is code (`EMAIL_RENDERERS` in the email module, keyed by
 * the same code); and what a root admin sets while the app runs, which is EMAIL_CONFIG.
 *
 * How code gets one: a service that sends, schedules or lists an email asks
 * `EmailTemplateDefinitionReader` for it by code.
 *
 * To add a fact every email has: add it to `EmailTemplateFacts`, and the compiler names every entry
 * of the list that lacks it. To add one only some have: add it to those emails in `EmailTemplateOwnFacts`.
 */
export type EmailTemplateDefinition = {
  [Code in EmailTemplateKey]: EmailTemplateFacts<Code> & (Code extends keyof EmailTemplateOwnFacts ? EmailTemplateOwnFacts[Code] : unknown);
}[EmailTemplateKey];

/** One email's definition: its shared facts and its own. What a function about that one email takes. */
export type EmailTemplateDefinitionOf<Code extends EmailTemplateKey> = Extract<EmailTemplateDefinition, { readonly code: Code }>;

/**
 * The emails EMAIL_CONFIG has a switch for: the ones whose definition says `settingsSwitch: true`.
 * Account emails (the password reset and the password-changed and email-changed notices) have
 * none: switching one off would silently break password recovery or hide a takeover. Nor does the
 * test email: it tests the setup as it stands. They all still obey the overall switch.
 */
export type SwitchableEmailTemplateKey = {
  [Code in EmailTemplateKey]: (typeof EMAIL_TEMPLATE_DEFINITIONS)[Code]['settingsSwitch'] extends true ? Code : never;
}[EmailTemplateKey];

/** Whom one email is about, as a type: `EmailService.send` requires the league exactly for the LEAGUE ones. */
export type EmailTemplateScopeOf<Code extends EmailTemplateKey> = (typeof EMAIL_TEMPLATE_DEFINITIONS)[Code]['scope'];

/** What an entry receipt shows (#867): each entry type lists its own content. */
export const EntryReceiptKind = {
  /** A roster: its picks by tier, and in a budget contest what they cost against the cap. */
  LINEUP: 'LINEUP',
  /** A pick'em week: every game's pick. */
  GAME_PICKS: 'GAME_PICKS',
  /** A bracket: its picks for the last rounds, champion first. */
  BRACKET: 'BRACKET',
  /** A survivor week: the one team picked. */
  SURVIVOR: 'SURVIVOR',
  /** A sweepstakes contest's entry once the draw deals it its picks: nothing to submit or change. */
  QUICK_PICK: 'QUICK_PICK',
  /** A squares entry's boxes once the numbers are drawn, each with its two numbers. */
  SQUARES: 'SQUARES',
} as const;
export type EntryReceiptKind = (typeof EntryReceiptKind)[keyof typeof EntryReceiptKind];

/** Why a reminder goes to its reader (#845, catalog row D2), which decides what it asks of them. */
export const EntryReminderKind = {
  /** No entry for the event yet, in a contest whose members pick. */
  NOT_ENTERED: 'NOT_ENTERED',
  /** An entry saved for the event but not submitted. */
  DRAFT: 'DRAFT',
  /** Not in a random draw yet: the draw deals the picks, so joining is all there is to do. */
  NOT_JOINED: 'NOT_JOINED',
  /** No box claimed on a squares grid yet. */
  NO_BOX: 'NO_BOX',
} as const;
export type EntryReminderKind = (typeof EntryReminderKind)[keyof typeof EntryReminderKind];

/** What a live standings email reports on (#877), which decides its subject and opening line. */
export const StandingsMomentKind = {
  /** A stroke-play round finished, and more rounds remain (catalog row E2). */
  ROUND: 'ROUND',
  /** Events of a season contest settled, and more events remain (E6). */
  EVENT: 'EVENT',
  /** Pick'em weeks settled, and more weeks remain (E3). */
  PICK_EM_WEEK: 'PICK_EM_WEEK',
  /** Survivor weeks settled, and more weeks remain (E3, with E5 for the reader's entries that went out). */
  SURVIVOR_WEEK: 'SURVIVOR_WEEK',
  /** Every game of a bracket round has a result, and more rounds remain (E4). */
  BRACKET_ROUND: 'BRACKET_ROUND',
} as const;
export type StandingsMomentKind = (typeof StandingsMomentKind)[keyof typeof StandingsMomentKind];

/** How a contest ended, which decides what its final results email says (#845 F1, F2). */
export const ContestResultsKind = {
  /** It settled with places: winners, the final top 10 and the reader's entries (F1, with F3). */
  SCORED: 'SCORED',
  /** It ended with no scores: nothing it covered was played (F2). */
  NO_SCORES: 'NO_SCORES',
} as const;
export type ContestResultsKind = (typeof ContestResultsKind)[keyof typeof ContestResultsKind];

/**
 * When a "New member joined" email goes (#903 B6): at once for each of the first `atOncePerDay` people to
 * join on a day (US Eastern), and the rest of a busy day together the next day.
 */
export const MemberJoinedTiming = {
  AT_ONCE: 'AT_ONCE',
  NEXT_DAY: 'NEXT_DAY',
} as const;
export type MemberJoinedTiming = (typeof MemberJoinedTiming)[keyof typeof MemberJoinedTiming];

/** Who changed an account's email address, for the email-changed email (#903 A5). */
export const EmailChangedBy = {
  ACCOUNT_OWNER: 'ACCOUNT_OWNER',
  ROOT_ADMIN: 'ROOT_ADMIN',
} as const;
export type EmailChangedBy = (typeof EmailChangedBy)[keyof typeof EmailChangedBy];

/** The two commissioner notices a Season slot set's start makes due, one then the other. */
export type EventNoticeKey = Extract<EmailTemplateKey, 'EVENT_COMING_UP' | 'EVENT_READY_FOR_CONTESTS'>;
