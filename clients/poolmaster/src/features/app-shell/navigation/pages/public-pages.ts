import type { PageRow } from './page-row';

/** The pages anyone may open, signed in or not. */
export const PUBLIC_PAGES = {
  // The landing page's head is the built shell's own.
  landing: { path: '/', guard: 'anyone', title: 'page.pageNames.landing', head: 'ownedByPage' },
  howToPlay: { path: '/how-to-play', guard: 'anyone', title: 'page.pageNames.howToPlay', description: 'page.pageDescriptions.howToPlay' },
  plans: {
    path: '/plans', guard: 'anyone', title: 'page.pageNames.plans',
    purpose: 'What each league plan allows, adds and costs, side by side, for anyone deciding whether to start a league or move one to another plan.',
  },
  // A contest-type page, not an event page: its address was kept (rules/ux-rules.md §13 item 7).
  clutchCard: { path: '/play/clutch-card', guard: 'anyone', title: 'page.pageNames.clutchCard', head: 'ownedByPage' },
  eventPage: { path: '/play/:sportUrlSegment/:sportLeagueUrlSegment/:urlSegment', guard: 'anyone', title: 'page.pageNames.eventPage', head: 'ownedByPage' },
  // An event page's address from before its sport league was in it; its page moves the link on to the page's own.
  eventPageOldAddress: { path: '/play/:sportUrlSegment/:urlSegment', guard: 'anyone', title: 'page.pageNames.eventPage', head: 'ownedByPage' },
  start: { path: '/start', guard: 'anyone', title: 'page.pageNames.start' },
  forgotPassword: { path: '/forgot-password', guard: 'anyone', title: 'page.pageNames.forgotPassword' },
  resetPassword: { path: '/reset-password', guard: 'anyone', title: 'page.pageNames.resetPassword' },
  undoEmailChange: { path: '/undo-email-change', guard: 'anyone', title: 'page.pageNames.undoEmailChange' },
  emailUnsubscribe: { path: '/email/unsubscribe', guard: 'anyone', title: 'page.pageNames.emailUnsubscribe' },
  joinLeague: { path: '/invite/:inviteCode', guard: 'anyone', title: 'page.pageNames.joinLeague' },
  joinTeam: { path: '/team-invite/:inviteCode', guard: 'anyone', title: 'page.pageNames.joinTeam' },
} as const satisfies Record<string, PageRow>;

/** A signed-in member's own pages, outside any league. */
export const MEMBER_PAGES = {
  welcome: { path: '/welcome', guard: 'member', title: 'page.pageNames.welcome' },
  myAccount: { path: '/my-account', guard: 'member', title: 'page.pageNames.myAccount' },
  // A link to a user, which opens that user where the viewer may see them.
  userLink: { path: '/users/:userId', guard: 'member', title: 'page.pageNames.userLink' },
  // A link to an entry that names no league, which opens the entry in its league.
  contestEntryLink: { path: '/contests/:contestId/entries/:entryId', guard: 'member', title: 'page.pageNames.contestEntry' },
} as const satisfies Record<string, PageRow>;
