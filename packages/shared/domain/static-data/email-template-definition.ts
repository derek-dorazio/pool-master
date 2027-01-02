/**
 * Static data: the system email definitions (#4441), one entry per `EmailTemplateKey`, loaded by the static
 * adapter (`staticDefinitionReader`) and read through `EmailTemplateDefinitionReader`. Read `README.md` beside
 * this file before changing it.
 *
 * - Belongs here: a fact that is true of an email itself (its category, its plan feature, whom it is about), and
 *   the facts one email has of its own (how long before a start it goes out, how long its link works).
 * - Does not belong here: anything a root admin, a commissioner or a feed can change while the app
 *   runs (the switches and hours in EMAIL_CONFIG), words a member reads (display strings), or how an email is
 *   drawn (its renderer, in the email module).
 * - To add a member: add it to `EmailTemplateKey`, and the compiler asks for its entry here with every fact and
 *   for its renderer in `EMAIL_RENDERERS`.
 *   To add a fact: add the field to `EmailTemplateDefinition`, and the compiler asks for it on every entry, or on
 *   the one email whose own fact it is.
 *
 * Do not import this list's value. Only the composition root does, to hand it to the adapter
 * (`packages/core-api/src/composition/definitions.ts`).
 */
import { EmailCategory, EmailTemplateKey, EmailTemplateScope, PlanFeature } from '@poolmaster/contract';
import { DAY_MS, MINUTE_MS } from '../durations';
import type { EmailTemplateDefinitionOf } from '../email-template-definition';

/** One number behind two facts each: how long the link works, and how long its email may still go out. */
const RESET_LINK_MINUTES = 10;
const UNDO_LINK_DAYS = 7;

export const EMAIL_TEMPLATE_DEFINITIONS = {
  [EmailTemplateKey.LEAGUE_MEMBER_INVITE]: {
    code: EmailTemplateKey.LEAGUE_MEMBER_INVITE,
    description: 'Invites someone to join a league.',
    category: EmailCategory.MEMBERSHIP,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
  },
  [EmailTemplateKey.LEAGUE_JOIN_SUCCESS]: {
    code: EmailTemplateKey.LEAGUE_JOIN_SUCCESS,
    description: 'Welcomes a member who has joined a league, with its open contests.',
    category: EmailCategory.MEMBERSHIP,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
  },
  [EmailTemplateKey.SQUAD_OWNER_INVITE]: {
    code: EmailTemplateKey.SQUAD_OWNER_INVITE,
    description: 'Invites someone with no account to co-own a team.',
    category: EmailCategory.MEMBERSHIP,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
  },
  [EmailTemplateKey.SQUAD_OWNER_ADDED]: {
    code: EmailTemplateKey.SQUAD_OWNER_ADDED,
    description: 'Tells someone with an account they now own or co-own a team.',
    category: EmailCategory.MEMBERSHIP,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
  },
  [EmailTemplateKey.CONTEST_ENTRY_COMPLETED]: {
    code: EmailTemplateKey.CONTEST_ENTRY_COMPLETED,
    description: 'Confirms a member\'s completed entry, with its picks.',
    category: EmailCategory.RECEIPTS,
    planFeature: PlanFeature.EMAIL_CONTEST_ENTRY_COMPLETED,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
    bracketRoundsShown: 3,
  },
  [EmailTemplateKey.CONTEST_STARTED_SUMMARY]: {
    code: EmailTemplateKey.CONTEST_STARTED_SUMMARY,
    description: 'Says a contest has started, with who entered.',
    category: EmailCategory.LIVE_STANDINGS,
    planFeature: PlanFeature.EMAIL_CONTEST_STARTED_SUMMARY,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
  },
  [EmailTemplateKey.CONTEST_ENTRY_REMINDER]: {
    code: EmailTemplateKey.CONTEST_ENTRY_REMINDER,
    description: 'Reminds a member who has not finished an entry, by itself, that entries close soon.',
    category: EmailCategory.CONTEST_UPDATES,
    planFeature: PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
    graceMinutes: 60,
    quietHoursAfterOpened: 6,
    closingTimeGivenWithinHours: 24,
  },
  // The same email as the automatic reminder (one renderer, one category, so a member's one switch
  // covers both), on a plan feature of its own.
  [EmailTemplateKey.CONTEST_ENTRY_REMINDER_SEND]: {
    code: EmailTemplateKey.CONTEST_ENTRY_REMINDER_SEND,
    description: 'The entry reminder a commissioner sends by hand to the members who have not finished an entry.',
    category: EmailCategory.CONTEST_UPDATES,
    planFeature: PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER_SEND,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
  },
  [EmailTemplateKey.CONTEST_OPENED]: {
    code: EmailTemplateKey.CONTEST_OPENED,
    description: 'Says a contest is open for entries.',
    category: EmailCategory.CONTEST_UPDATES,
    planFeature: PlanFeature.EMAIL_CONTEST_OPENED,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
  },
  [EmailTemplateKey.CONTEST_STANDINGS]: {
    code: EmailTemplateKey.CONTEST_STANDINGS,
    description: 'Gives a live contest\'s standings after a round.',
    category: EmailCategory.LIVE_STANDINGS,
    planFeature: PlanFeature.EMAIL_CONTEST_STANDINGS,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
    graceMinutes: 60,
    leadersShown: 10,
  },
  [EmailTemplateKey.CONTEST_RESULTS]: {
    code: EmailTemplateKey.CONTEST_RESULTS,
    description: 'Gives a finished contest\'s results.',
    category: EmailCategory.RESULTS,
    planFeature: PlanFeature.EMAIL_CONTEST_RESULTS,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
    leadersShown: 10,
  },
  [EmailTemplateKey.CONTEST_EVENT_CHANGED]: {
    code: EmailTemplateKey.CONTEST_EVENT_CHANGED,
    description: 'Says a contest\'s event moved, was postponed or was called off.',
    category: EmailCategory.CONTEST_UPDATES,
    // Every league hears of a change to its contest's event, whatever its plan.
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
  },
  [EmailTemplateKey.EVENT_COMING_UP]: {
    code: EmailTemplateKey.EVENT_COMING_UP,
    description: 'Tells commissioners an event their league plays starts soon.',
    category: EmailCategory.COMMISSIONER_UPDATES,
    planFeature: PlanFeature.EMAIL_EVENT_COMING_UP,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
    comingUpDays: 10,
  },
  [EmailTemplateKey.EVENT_READY_FOR_CONTESTS]: {
    code: EmailTemplateKey.EVENT_READY_FOR_CONTESTS,
    description: 'Tells commissioners an event is ready for contests.',
    category: EmailCategory.COMMISSIONER_UPDATES,
    planFeature: PlanFeature.EMAIL_EVENT_READY_FOR_CONTESTS,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
    readyDays: 7,
  },
  [EmailTemplateKey.CONTEST_NOT_OPEN]: {
    code: EmailTemplateKey.CONTEST_NOT_OPEN,
    description: 'Tells commissioners a contest still in draft is close to its entry deadline.',
    category: EmailCategory.COMMISSIONER_UPDATES,
    planFeature: PlanFeature.EMAIL_CONTEST_NOT_OPEN,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
    hoursBeforeClose: 48,
    quietHoursAfterCreated: 6,
  },
  [EmailTemplateKey.EVENT_STILL_DRAFT]: {
    code: EmailTemplateKey.EVENT_STILL_DRAFT,
    description: 'Tells root admins an event about to start is still a draft.',
    category: EmailCategory.ROOT_ADMIN,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.PLATFORM,
    daysBefore: 7,
  },
  [EmailTemplateKey.SLOT_RESETTLED_AUTOMATICALLY]: {
    code: EmailTemplateKey.SLOT_RESETTLED_AUTOMATICALLY,
    description: 'Tells root admins a correction re-settled a slot by itself, or could not.',
    category: EmailCategory.ROOT_ADMIN,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.PLATFORM,
  },
  [EmailTemplateKey.PASSWORD_RESET]: {
    code: EmailTemplateKey.PASSWORD_RESET,
    description: 'Carries a password reset link.',
    category: EmailCategory.ACCOUNT,
    planFeature: null,
    settingsSwitch: false,
    keepsContent: false,
    // A reset email is never sent after its link is dead.
    sendWithinMs: RESET_LINK_MINUTES * MINUTE_MS,
    scope: EmailTemplateScope.PLATFORM,
    linkMinutes: RESET_LINK_MINUTES,
  },
  [EmailTemplateKey.PASSWORD_CHANGED]: {
    code: EmailTemplateKey.PASSWORD_CHANGED,
    description: 'Tells an account\'s holder its password was changed.',
    category: EmailCategory.ACCOUNT,
    planFeature: null,
    settingsSwitch: false,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.PLATFORM,
  },
  [EmailTemplateKey.EMAIL_CHANGED]: {
    code: EmailTemplateKey.EMAIL_CHANGED,
    description: 'Tells an account\'s old address that its email was changed, with a link to undo it.',
    category: EmailCategory.ACCOUNT,
    planFeature: null,
    settingsSwitch: false,
    // The email carries the undo link, so the outbox keeps no copy of it, and never sends it
    // after the link is dead.
    keepsContent: false,
    sendWithinMs: UNDO_LINK_DAYS * DAY_MS,
    scope: EmailTemplateScope.PLATFORM,
    undoLinkDays: UNDO_LINK_DAYS,
  },
  [EmailTemplateKey.EMAIL_TEST]: {
    code: EmailTemplateKey.EMAIL_TEST,
    description: 'A root admin\'s test of the email setup.',
    category: EmailCategory.ROOT_ADMIN,
    planFeature: null,
    settingsSwitch: false,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.PLATFORM,
  },
  [EmailTemplateKey.YEAR_IN_REVIEW]: {
    code: EmailTemplateKey.YEAR_IN_REVIEW,
    description: 'Gives a team its year in the league, after the year ends.',
    category: EmailCategory.RESULTS,
    planFeature: PlanFeature.EMAIL_YEAR_IN_REVIEW,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
  },
  [EmailTemplateKey.EVENT_WEEKLY_DIGEST]: {
    code: EmailTemplateKey.EVENT_WEEKLY_DIGEST,
    description: 'Gives commissioners a Monday list of the events coming up.',
    category: EmailCategory.COMMISSIONER_UPDATES,
    // It replaces "Coming up soon" for a league that chose it, so it starts on the same plan.
    planFeature: PlanFeature.EMAIL_EVENT_COMING_UP,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
    windowDays: 14,
    weekDays: 7,
  },
  [EmailTemplateKey.LEAGUE_MEMBER_JOINED]: {
    code: EmailTemplateKey.LEAGUE_MEMBER_JOINED,
    description: 'Tells commissioners who joined the league.',
    category: EmailCategory.COMMISSIONER_UPDATES,
    planFeature: PlanFeature.EMAIL_LEAGUE_MEMBER_JOINED,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
    atOncePerDay: 3,
  },
  [EmailTemplateKey.CONTEST_EXPANDED]: {
    code: EmailTemplateKey.CONTEST_EXPANDED,
    description: 'Tells the league\'s other commissioners a contest was expanded.',
    // About the league's account, so always sent (the #931 plan §8).
    category: EmailCategory.ACCOUNT,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
  },
  [EmailTemplateKey.LEAGUE_PLAN_PREVIEW_ENDING]: {
    code: EmailTemplateKey.LEAGUE_PLAN_PREVIEW_ENDING,
    description: 'Warns commissioners the league\'s Premium preview ends soon.',
    // The only warning before the league moves to Free (no grace period), so it can't be turned off.
    category: EmailCategory.ACCOUNT,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
    reminderDaysBefore: [30, 7, 1],
  },
  [EmailTemplateKey.CONTEST_RESULTS_CORRECTED]: {
    code: EmailTemplateKey.CONTEST_RESULTS_CORRECTED,
    description: 'Tells commissioners a correction changed their settled results.',
    category: EmailCategory.COMMISSIONER_UPDATES,
    // Every league's commissioners hear of a correction to their settled results: no plan leaves it out.
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    scope: EmailTemplateScope.LEAGUE,
  },
} as const satisfies { [Code in EmailTemplateKey]: EmailTemplateDefinitionOf<Code> };
