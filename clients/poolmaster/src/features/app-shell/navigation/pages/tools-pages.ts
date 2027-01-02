import type { PageRow } from './page-row';

/** Where every Commissioner tools page of one league sits. */
const TOOLS = '/league/:leagueCode/admin';

/** Commissioner tools: the pages of a league that only those the API says manage it may open. */
export const TOOLS_PAGES = {
  leagueSettings: {
    path: TOOLS,
    guard: 'commissioner',
    title: 'page.pageNames.leagueSettings',
    menuTitle: 'page.pageNames.leagueSettingsInMenu',
    purpose: "A commissioner changes the league's name, description and icon in one save, and sees its web address and commissioners.",
  },
  championshipSettings: {
    path: `${TOOLS}/championships/edit`,
    guard: 'commissioner',
    title: 'page.pageNames.championshipSettings',
    menuTitle: 'page.pageNames.championshipSettingsInMenu',
  },
  eventEmails: { path: `${TOOLS}/event-emails/edit`, guard: 'commissioner', title: 'page.pageNames.eventEmails' },
  leaguePlan: {
    path: `${TOOLS}/plan`,
    guard: 'commissioner',
    title: 'page.pageNames.leaguePlan',
    purpose: "A commissioner sees the league's plan and what it uses of it, compares every plan, moves the league to another, and sees the league's payments.",
  },
  leagueStatus: {
    path: `${TOOLS}/status`,
    guard: 'commissioner',
    title: 'page.pageNames.leagueStatus',
    purpose: 'A commissioner inactivates the league, activates it again, or deletes it.',
  },
  // The plan's old edit address; its page moves the link on to Plan.
  leaguePlanEditLink: { path: `${TOOLS}/plan/edit`, guard: 'commissioner', title: 'page.pageNames.leaguePlan' },
  manageTeams: { path: `${TOOLS}/teams`, guard: 'commissioner', title: 'page.pageNames.manageTeams' },
  manageTeam: { path: `${TOOLS}/teams/:teamId`, guard: 'commissioner', title: 'page.pageNames.manageTeam' },
  manageTeamEdit: { path: `${TOOLS}/teams/:teamId/edit`, guard: 'commissioner', title: 'page.pageNames.manageTeamEdit' },
  invites: {
    path: `${TOOLS}/invites`,
    guard: 'commissioner',
    title: 'page.pageNames.invites',
    purpose: 'Where a commissioner brings people into the league, by email or by the join link, and follows the invites still waiting on an answer.',
  },
  manageContests: {
    path: `${TOOLS}/contests`,
    guard: 'commissioner',
    title: 'page.pageNames.manageContests',
    purpose: "Every contest the league runs or has finished, where a commissioner opens one to manage it, creates one, opens one to the league or deletes one still in setup.",
  },
  createContest: {
    path: `${TOOLS}/contests/new`,
    guard: 'commissioner',
    title: 'page.pageNames.createContest',
    purpose: 'Where a commissioner browses the events of one sport league to set up a contest on, those ready now and those coming soon.',
  },
  setUpContest: {
    path: `${TOOLS}/contests/new/:sportEventId`,
    guard: 'commissioner',
    title: 'page.pageNames.setUpContest',
    purpose: 'Where a commissioner sets up a new contest on one event: its format, the preset it starts from, where it starts, its rules and its name.',
  },
  contestTypes: { path: `${TOOLS}/contest-types`, guard: 'commissioner', title: 'page.pageNames.contestTypes', purpose: 'Every contest the league could run all year, by sport and league, for a commissioner choosing one to create.' },
  manageContest: {
    path: `${TOOLS}/contests/:contestId`,
    guard: 'commissioner',
    title: 'page.pageNames.manageContest',
    purpose: 'Where a commissioner runs one contest: what it needs next, its settings while they can change, opening it, running its draw, and deleting it before it opens.',
  },
  editContest: {
    path: `${TOOLS}/contests/:contestId/edit`,
    guard: 'commissioner',
    title: 'page.pageNames.editContest',
    purpose: 'Where a commissioner changes the name, rules and scoring of a contest that is not open yet.',
  },
} as const satisfies Record<string, PageRow>;
