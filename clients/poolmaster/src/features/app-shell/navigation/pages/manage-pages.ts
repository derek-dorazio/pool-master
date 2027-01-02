import type { ForwardRow, FrameRow, PageRow } from './page-row';

/** Where every Manage page sits. */
const MANAGE = '/manage';
const SPORT = `${MANAGE}/sports/:sport`;
const LEAGUE = `${SPORT}/leagues/:leagueId`;
const EVENT = `${SPORT}/events/:eventId`;

/** The frames Manage's pages are drawn in. */
export const MANAGE_FRAMES = {
  // One sport: its words and definition, read once for every page of the sport.
  manageSport: { path: SPORT, guard: 'rootAdmin' },
  // One sport league's page: its header over its views.
  manageLeague: { path: LEAGUE, guard: 'rootAdmin', frame: 'manageSport' },
  // One event: read once, then its header over its views.
  manageEventRead: { path: EVENT, guard: 'rootAdmin', frame: 'manageSport' },
  manageEvent: { path: EVENT, guard: 'rootAdmin', frame: 'manageEventRead' },
} as const satisfies Record<string, FrameRow>;

/** Manage: the root admin's pages. */
export const MANAGE_PAGES = {
  manageFindings: { path: `${MANAGE}/findings`, guard: 'rootAdmin', title: 'page.pageNames.manageFindings', menuTitle: 'page.pageNames.manageFindingsInMenu', purpose: 'The root admin\'s start page: what the syncs found, the jobs that failed and the emails we could not send, each with what to do about it.' },
  manageStartingSoon: { path: `${MANAGE}/findings/starting-soon`, guard: 'rootAdmin', title: 'page.pageNames.manageStartingSoon' },
  manageMapFindingParticipant: { path: `${MANAGE}/findings/:findingId/map-participant`, guard: 'rootAdmin', title: 'page.pageNames.manageMapFindingParticipant', purpose: 'Maps a participant a feed sent under a name or id we do not know to one of the sport league\'s participants, which resolves the finding.' },
  manageSports: { path: `${MANAGE}/sports`, guard: 'rootAdmin', title: 'page.pageNames.manageSports', menuTitle: 'page.pageNames.manageSportsInMenu' },
  manageProfiles: { path: `${MANAGE}/sports/profiles`, guard: 'rootAdmin', title: 'page.pageNames.manageProfiles' },
  manageChampionshipYears: {
    path: `${MANAGE}/sports/championship-years`,
    guard: 'rootAdmin',
    title: 'page.pageNames.manageChampionshipYears',
    purpose: 'Every global championship year, to see whether it has settled and which contests not yet final hold it open.',
  },
  manageLeagueEvents: { path: `${LEAGUE}/events`, guard: 'rootAdmin', frame: 'manageLeague', title: 'page.pageNames.manageLeagueEvents' },
  manageLeagueParticipants: { path: `${LEAGUE}/participants`, guard: 'rootAdmin', frame: 'manageLeague', title: 'page.pageNames.manageLeagueParticipants' },
  manageLeagueActivity: { path: `${LEAGUE}/activity`, guard: 'rootAdmin', frame: 'manageLeague', title: 'page.pageNames.manageLeagueActivity' },
  manageLeagueContestTemplates: { path: `${LEAGUE}/contest-templates`, guard: 'rootAdmin', frame: 'manageLeague', title: 'page.pageNames.manageLeagueContestTemplates' },
  manageLeagueSeason: { path: `${LEAGUE}/season`, guard: 'rootAdmin', frame: 'manageLeague', title: 'page.pageNames.manageLeagueSeason' },
  manageLeagueDefinitions: { path: `${LEAGUE}/definitions`, guard: 'rootAdmin', frame: 'manageLeague', title: 'page.pageNames.manageLeagueDefinitions' },
  manageEventField: { path: `${EVENT}/field`, guard: 'rootAdmin', frame: 'manageEvent', title: 'page.pageNames.manageEventField' },
  manageEventSlots: { path: `${EVENT}/slots`, guard: 'rootAdmin', frame: 'manageEvent', title: 'page.pageNames.manageEventSlots' },
  manageEventRounds: { path: `${EVENT}/rounds`, guard: 'rootAdmin', frame: 'manageEvent', title: 'page.pageNames.manageEventRounds' },
  manageEventContests: { path: `${EVENT}/contests`, guard: 'rootAdmin', frame: 'manageEvent', title: 'page.pageNames.manageEventContests' },
  manageEventActivity: { path: `${EVENT}/activity`, guard: 'rootAdmin', frame: 'manageEvent', title: 'page.pageNames.manageEventActivity' },
  manageEventSettings: {
    path: `${EVENT}/settings`,
    guard: 'rootAdmin',
    frame: 'manageEvent',
    title: 'page.pageNames.manageEventSettings',
    purpose: 'One event\'s release, details and automatic lifecycle, to release it, correct its name, venue or location, and change its tiers.',
  },
  // A participant's old page; its page moves the link on to the league's Participants view.
  manageParticipantLink: { path: `${SPORT}/participants/:participantId/*`, guard: 'rootAdmin', frame: 'manageSport', title: 'page.pageNames.manageParticipantLink' },
  manageCustomerLeagues: {
    path: `${MANAGE}/customers/leagues`,
    guard: 'rootAdmin',
    title: 'page.pageNames.manageCustomerLeagues',
    menuTitle: 'page.pageNames.manageCustomerLeaguesInMenu',
    purpose: 'Every league on the platform, to find one, open it, change its plan, or extend its free preview.',
  },
  manageCustomerUsers: {
    path: `${MANAGE}/customers/users`,
    guard: 'rootAdmin',
    title: 'page.pageNames.manageCustomerUsers',
    menuTitle: 'page.pageNames.manageCustomerUsersInMenu',
    purpose: 'Every user on the platform, to find one, change their name, status or role, reset their password, or delete their account.',
  },
  managePlans: { path: `${MANAGE}/plans`, guard: 'rootAdmin', title: 'page.pageNames.managePlans' },
  manageActivity: { path: `${MANAGE}/activity`, guard: 'rootAdmin', title: 'page.pageNames.manageActivity' },
  manageNotifications: { path: `${MANAGE}/notifications`, guard: 'rootAdmin', title: 'page.pageNames.manageNotifications' },
  manageEmailSettings: { path: `${MANAGE}/notifications/email-settings`, guard: 'rootAdmin', title: 'page.pageNames.manageEmailSettings' },
  manageProviders: { path: `${MANAGE}/providers`, guard: 'rootAdmin', title: 'page.pageNames.manageProviders' },
  manageLoadDocument: { path: `${MANAGE}/providers/load-document`, guard: 'rootAdmin', title: 'page.pageNames.manageLoadDocument' },
  managePricing: { path: `${MANAGE}/pricing`, guard: 'rootAdmin', title: 'page.pageNames.managePricing' },
} as const satisfies Record<string, PageRow>;

/** Manage's addresses that open another page: a section's own address lands on its first page. */
export const MANAGE_FORWARDS = {
  // Manage itself opens Findings, what needs the root admin now.
  manage: { path: MANAGE, guard: 'rootAdmin', opens: 'manageFindings' },
  manageCustomers: { path: `${MANAGE}/customers`, guard: 'rootAdmin', opens: 'manageCustomerLeagues' },
  // A sport has no page of its own: its leagues are listed together on Sports.
  manageSportStart: { path: SPORT, guard: 'rootAdmin', frame: 'manageSport', opens: 'manageSports' },
  manageLeagueStart: { path: LEAGUE, guard: 'rootAdmin', frame: 'manageLeague', opens: 'manageLeagueEvents' },
  // The tab that Season and Definitions split from: old links open Season.
  manageLeagueStructureStart: { path: `${LEAGUE}/structure`, guard: 'rootAdmin', frame: 'manageLeague', opens: 'manageLeagueSeason' },
  manageEventStart: { path: EVENT, guard: 'rootAdmin', frame: 'manageEvent', opens: 'manageEventField' },
} as const satisfies Record<string, ForwardRow>;
