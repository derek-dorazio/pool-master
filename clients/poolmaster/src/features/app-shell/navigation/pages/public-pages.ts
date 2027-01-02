import type { PageRow } from './page-row';

/** The pages anyone may open, signed in or not. */
export const PUBLIC_PAGES = {
  // The landing page's head is the built shell's own.
  landing: { path: '/', guard: 'anyone', title: 'page.pageNames.landing', head: 'ownedByPage' },
  howToPlay: { path: '/how-to-play', guard: 'anyone', title: 'page.pageNames.howToPlay', description: 'page.pageDescriptions.howToPlay', purpose: 'Where anyone sees every way to play, by sport and league, and a commissioner starts a contest from one.' },
  plans: {
    path: '/plans', guard: 'anyone', title: 'page.pageNames.plans',
    purpose: 'What each league plan allows, adds and costs, side by side, for anyone deciding whether to start a league or move one to another plan.',
  },
  // A contest-type page, not an event page: its address was kept (rules/ux-rules.md §13 item 7).
  clutchCard: { path: '/play/clutch-card', guard: 'anyone', title: 'page.pageNames.clutchCard', head: 'ownedByPage', purpose: 'Where someone new to Clutch Cards learns what one is, which are coming, and starts a pool for the next.' },
  eventPage: { path: '/play/:sportUrlSegment/:sportLeagueUrlSegment/:urlSegment', guard: 'anyone', title: 'page.pageNames.eventPage', head: 'ownedByPage', purpose: 'Where an ad, an email or a shared link about one event lands: what the event is, every way to play it, and a start.' },
  // An event page's address from before its sport league was in it; its page moves the link on to the page's own.
  eventPageOldAddress: { path: '/play/:sportUrlSegment/:urlSegment', guard: 'anyone', title: 'page.pageNames.eventPage', head: 'ownedByPage', purpose: 'Keeps old links to an event page working by moving them on to its address.' },
  start: { path: '/start', guard: 'anyone', title: 'page.pageNames.start', purpose: 'Where every event page button goes: it takes a visitor to sign up, and a commissioner to the league they start the contest in.' },
  forgotPassword: { path: '/forgot-password', guard: 'anyone', title: 'page.pageNames.forgotPassword' },
  resetPassword: { path: '/reset-password', guard: 'anyone', title: 'page.pageNames.resetPassword' },
  undoEmailChange: { path: '/undo-email-change', guard: 'anyone', title: 'page.pageNames.undoEmailChange' },
  emailUnsubscribe: { path: '/email/unsubscribe', guard: 'anyone', title: 'page.pageNames.emailUnsubscribe' },
  joinLeague: { path: '/invite/:inviteCode', guard: 'anyone', title: 'page.pageNames.joinLeague' },
  joinTeam: { path: '/team-invite/:inviteCode', guard: 'anyone', title: 'page.pageNames.joinTeam' },
} as const satisfies Record<string, PageRow>;

/** My account: one page for each part of it, which the shell draws as the row under its bar. */
export const ACCOUNT_PAGES = {
  myAccount: {
    path: '/my-account',
    guard: 'member',
    title: 'page.pageNames.myAccount',
    menuTitle: 'page.pageNames.myAccountProfile',
    purpose: 'Where a member changes their own name, email and username.',
  },
  myAccountPreferences: {
    path: '/my-account/preferences',
    guard: 'member',
    title: 'page.pageNames.myAccountPreferences',
    purpose: 'Where a member sets their time zone, number and date style, clock and theme.',
  },
  myAccountSignIn: {
    path: '/my-account/sign-in',
    guard: 'member',
    title: 'page.pageNames.myAccountSignIn',
    purpose: 'Where a member changes their password.',
  },
  myAccountEmails: {
    path: '/my-account/emails',
    guard: 'member',
    title: 'page.pageNames.myAccountEmails',
    purpose: 'Where a member turns each kind of optional email on or off for every league.',
  },
  myAccountPayments: {
    path: '/my-account/payments',
    guard: 'member',
    title: 'page.pageNames.myAccountPayments',
    purpose: 'Where a member sees what they have paid in their leagues.',
  },
  myAccountAccount: {
    path: '/my-account/account',
    guard: 'member',
    title: 'page.pageNames.myAccountAccount',
    purpose: 'Where a member hides their account from their leagues, shows it again or deletes it.',
  },
} as const satisfies Record<string, PageRow>;

/** A signed-in member's other pages, outside any league. */
export const MEMBER_PAGES = {
  welcome: { path: '/welcome', guard: 'member', title: 'page.pageNames.welcome' },
  // A link to a user, which opens that user where the viewer may see them.
  userLink: { path: '/users/:userId', guard: 'member', title: 'page.pageNames.userLink' },
  // A link to an entry that names no league, which opens the entry in its league.
  contestEntryLink: { path: '/contests/:contestId/entries/:entryId', guard: 'member', title: 'page.pageNames.contestEntry' },
} as const satisfies Record<string, PageRow>;
