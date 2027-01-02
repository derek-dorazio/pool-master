import type { ReactElement, ComponentType } from 'react';
import { AuthHomePage } from '@/features/auth/auth-home-page';
import type { FrameKey, PageKey } from '@/features/app-shell/navigation/pages';
import { CanonicalLeagueCode } from '@/features/leagues/canonical-league-code';

/** What a page's or a frame's module gives the router: its component, or the element drawn for it. */
type LoadedRoute = { Component: ComponentType } | { element: ReactElement };

/**
 * The module of every page in the registry, loaded on the page's first visit (#115): a visitor
 * downloads only the pages they open, and the page on screen stays until the next is ready. Every
 * export of a page module is loaded this way: one static import of it would pull the module back
 * into the entry chunk.
 *
 * Keyed by page key, so a page with no module, or a module with no page, does not compile. This
 * file holds lazy imports and no fact about a page: those are on the page's row. Only the router
 * imports it, because a feature that did would import every page.
 */
export const PAGE_MODULES: Record<PageKey, () => Promise<LoadedRoute>> = {
  // The landing page is needed on first paint, so it is not split off.
  landing: () => Promise.resolve({ Component: AuthHomePage }),
  howToPlay: () => import('@/features/contest-types/how-to-play-page').then((module) => ({ Component: module.HowToPlayPage })),
  plans: () => import('@/features/plans/public-plans/public-plans-page').then((module) => ({ Component: module.PublicPlansPage })),
  clutchCard: () => import('@/features/clutch-card/clutch-card-page').then((module) => ({ Component: module.ClutchCardPage })),
  eventPage: () => import('@/features/event-pages/event-page').then((module) => ({ Component: module.EventPage })),
  eventPageOldAddress: () => import('@/features/event-pages/event-page').then((module) => ({ Component: module.EventPageAtSportAddress })),
  start: () => import('@/features/event-pages/start-page').then((module) => ({ Component: module.StartPage })),
  forgotPassword: () => import('@/features/auth/forgot-password-page').then((module) => ({ Component: module.ForgotPasswordPage })),
  resetPassword: () => import('@/features/auth/reset-password-page').then((module) => ({ Component: module.ResetPasswordPage })),
  undoEmailChange: () => import('@/features/auth/undo-email-change-page').then((module) => ({ Component: module.UndoEmailChangePage })),
  emailUnsubscribe: () => import('@/features/account/email-unsubscribe-page').then((module) => ({ Component: module.EmailUnsubscribePage })),
  joinLeague: () => import('@/features/leagues/join-league-page').then((module) => ({ Component: module.JoinLeaguePage })),
  joinTeam: () => import('@/features/teams/join-team-owner-page').then((module) => ({ Component: module.JoinTeamOwnerPage })),
  welcome: () => import('@/features/leagues/leagues-page').then((module) => ({ Component: module.WelcomePage })),
  myAccount: () => import('@/features/account/my-account/my-account-profile-page').then((module) => ({ Component: module.MyAccountProfilePage })),
  myAccountPreferences: () => import('@/features/account/my-account/my-account-preferences-page').then((module) => ({ Component: module.MyAccountPreferencesPage })),
  myAccountSignIn: () => import('@/features/account/my-account/my-account-sign-in-page').then((module) => ({ Component: module.MyAccountSignInPage })),
  myAccountEmails: () => import('@/features/account/my-account/my-account-emails-page').then((module) => ({ Component: module.MyAccountEmailsPage })),
  myAccountPayments: () => import('@/features/account/my-account/my-account-payments-page').then((module) => ({ Component: module.MyAccountPaymentsPage })),
  myAccountAccount: () => import('@/features/account/my-account/my-account-account-page').then((module) => ({ Component: module.MyAccountAccountPage })),
  userLink: () => import('@/features/account/user-page-redirect').then((module) => ({ Component: module.UserPageRedirect })),
  contestEntryLink: () => import('@/features/contests/contest-entry-league-redirect').then((module) => ({ Component: module.ContestEntryLeagueRedirect })),
  // League Home takes the league's code in any case and moves the address to the stored one.
  leagueHome: async () => {
    const { LeagueHomePage } = await import('@/features/leagues/league-home-page');
    return { element: <CanonicalLeagueCode><LeagueHomePage /></CanonicalLeagueCode> };
  },
  leagueMyTeam: () => import('@/features/teams/my-team/my-team-page').then((module) => ({ Component: module.MyTeamPage })),
  leagueMyTeamEdit: () => import('@/features/teams/my-team-edit-page').then((module) => ({ Component: module.MyTeamEditPage })),
  leagueTeams: () => import('@/features/teams/teams-page').then((module) => ({ Component: module.TeamsPage })),
  leagueTeam: () => import('@/features/teams/team/team-page').then((module) => ({ Component: module.TeamPage })),
  allYears: () => import('@/features/championships/all-years-page').then((module) => ({ Component: module.AllYearsPage })),
  teamAllTime: () => import('@/features/championships/team-all-time-page').then((module) => ({ Component: module.TeamAllTimePage })),
  leagueChampionships: () => import('@/features/championships/championships-redirect').then((module) => ({ Component: module.ChampionshipsRedirect })),
  championship: () => import('@/features/championships/championship-page').then((module) => ({ Component: module.ChampionshipPage })),
  trophyCase: () => import('@/features/championships/trophy-case-page').then((module) => ({ Component: module.TrophyCasePage })),
  championshipTeams: () => import('@/features/championships/team-year-redirect').then((module) => ({ Component: module.TeamYearRedirect })),
  teamYear: () => import('@/features/championships/team-year-page').then((module) => ({ Component: module.TeamYearPage })),
  pointsRace: () => import('@/features/championships/points-race-page').then((module) => ({ Component: module.PointsRacePage })),
  cupPointsRace: () => import('@/features/championships/points-race-page').then((module) => ({ Component: module.PointsRacePage })),
  cupSquadPoints: () => import('@/features/championships/cup-squad-points-page').then((module) => ({ Component: module.CupSquadPointsPage })),
  pointsRaceOldLink: () => import('@/features/championships/points-race-page').then((module) => ({ Component: module.PointsRaceOldLinkRedirect })),
  pointsRaceOldSquadLink: () => import('@/features/championships/points-race-page').then((module) => ({ Component: module.PointsRaceOldLinkRedirect })),
  contest: () => import('@/features/contests/contest-page').then((module) => ({ Component: module.ContestPage })),
  contestLeaderboardLink: () => import('@/features/contests/contest-page').then((module) => ({ Component: module.ContestLeaderboardRedirect })),
  contestEntry: () => import('@/features/contests/contest-entry-page').then((module) => ({ Component: module.ContestEntryPage })),
  leagueStatus: () => import('@/features/leagues/league-status-page').then((module) => ({ Component: module.LeagueStatusPage })),
  leagueSettings: () => import('@/features/leagues/league-settings-page').then((module) => ({ Component: module.LeagueSettingsPage })),
  championshipSettings: () => import('@/features/championships/edit-championship-settings-page').then((module) => ({ Component: module.EditChampionshipSettingsPage })),
  eventEmails: () => import('@/features/leagues/edit-event-emails-page').then((module) => ({ Component: module.EditEventEmailsPage })),
  leaguePlan: () => import('@/features/plans/league-plan/league-plan-page').then((module) => ({ Component: module.LeaguePlanPage })),
  leaguePlanEditLink: () => import('@/features/plans/league-plan/league-plan-page').then((module) => ({ Component: module.LeaguePlanEditRedirect })),
  manageTeams: () => import('@/features/teams/manage-teams-page').then((module) => ({ Component: module.ManageTeamsPage })),
  manageTeam: () => import('@/features/teams/manage-team/manage-team-page').then((module) => ({ Component: module.ManageTeamPage })),
  manageTeamEdit: () => import('@/features/teams/admin-edit-team-page').then((module) => ({ Component: module.AdminEditTeamPage })),
  invites: () => import('@/features/teams/invites/invites-page').then((module) => ({ Component: module.InvitesPage })),
  manageContests: () => import('@/features/contests/manage-contests-page').then((module) => ({ Component: module.ManageContestsPage })),
  createContest: () => import('@/features/contests/create-contest/create-contest-list-page').then((module) => ({ Component: module.CreateContestListPage })),
  setUpContest: () => import('@/features/contests/create-contest/create-contest-page').then((module) => ({ Component: module.CreateContestPage })),
  contestTypes: () => import('@/features/contest-types/league-contest-types-page').then((module) => ({ Component: module.LeagueContestTypesPage })),
  manageContest: () => import('@/features/contests/manage-contest/manage-contest-page').then((module) => ({ Component: module.ManageContestPage })),
  editContest: () => import('@/features/contests/edit-contest-page').then((module) => ({ Component: module.EditContestPage })),
  manageFindings: () => import('@/features/root-admin/root-admin-findings-page').then((module) => ({ Component: module.RootAdminFindingsPage })),
  manageStartingSoon: () => import('@/features/root-admin/root-admin-starting-soon-page').then((module) => ({ Component: module.RootAdminStartingSoonPage })),
  manageMapFindingParticipant: () => import('@/features/root-admin/root-admin-map-finding-participant-page').then((module) => ({ Component: module.RootAdminMapFindingParticipantPage })),
  manageSports: () => import('@/features/root-admin/root-admin-sports-page').then((module) => ({ Component: module.RootAdminSportsPage })),
  manageProfiles: () => import('@/features/root-admin/root-admin-profiles-page').then((module) => ({ Component: module.RootAdminProfilesPage })),
  manageChampionshipYears: () => import('@/features/root-admin/root-admin-championship-years-page').then((module) => ({ Component: module.RootAdminChampionshipYearsPage })),
  manageLeagueEvents: () => import('@/features/root-admin/league-events-tab').then((module) => ({ Component: module.LeagueEventsTab })),
  manageLeagueParticipants: () => import('@/features/root-admin/league-participants-tab').then((module) => ({ Component: module.LeagueParticipantsTab })),
  manageLeagueActivity: () => import('@/features/root-admin/league-activity-tab').then((module) => ({ Component: module.LeagueActivityTab })),
  manageLeagueContestTemplates: () => import('@/features/root-admin/league-contest-templates-tab').then((module) => ({ Component: module.LeagueContestTemplatesTab })),
  manageLeagueSeason: () => import('@/features/root-admin/league-season-tab').then((module) => ({ Component: module.LeagueSeasonTab })),
  manageLeagueDefinitions: () => import('@/features/root-admin/league-definitions-tab').then((module) => ({ Component: module.LeagueDefinitionsTab })),
  manageEventField: () => import('@/features/root-admin/event-field-tab').then((module) => ({ Component: module.EventFieldTab })),
  manageEventSlots: () => import('@/features/root-admin/event-slots-tab').then((module) => ({ Component: module.EventSlotsTab })),
  manageEventRounds: () => import('@/features/root-admin/event-rounds-tab').then((module) => ({ Component: module.EventRoundsTab })),
  manageEventContests: () => import('@/features/root-admin/event-contests-tab').then((module) => ({ Component: module.EventContestsTab })),
  manageEventActivity: () => import('@/features/root-admin/event-activity-tab').then((module) => ({ Component: module.EventActivityTab })),
  manageEventSettings: () => import('@/features/root-admin/event-settings-tab').then((module) => ({ Component: module.EventSettingsTab })),
  manageParticipantLink: () => import('@/features/root-admin/participant-link-redirect').then((module) => ({ Component: module.ParticipantLinkRedirect })),
  manageCustomerLeagues: () => import('@/features/root-admin/root-admin-customer-leagues-page').then((module) => ({ Component: module.RootAdminCustomerLeaguesPage })),
  manageCustomerUsers: () => import('@/features/root-admin/root-admin-customer-users-page').then((module) => ({ Component: module.RootAdminCustomerUsersPage })),
  managePlans: () => import('@/features/root-admin/root-admin-plans-page').then((module) => ({ Component: module.RootAdminPlansPage })),
  manageActivity: () => import('@/features/root-admin/root-admin-activity-page').then((module) => ({ Component: module.RootAdminActivityPage })),
  manageNotifications: () => import('@/features/root-admin/root-admin-notifications-page').then((module) => ({ Component: module.RootAdminNotificationsPage })),
  manageEmailSettings: () => import('@/features/root-admin/root-admin-email-settings-page').then((module) => ({ Component: module.RootAdminEmailSettingsPage })),
  manageProviders: () => import('@/features/root-admin/root-admin-providers-page').then((module) => ({ Component: module.RootAdminProvidersPage })),
  manageLoadDocument: () => import('@/features/root-admin/root-admin-load-document-page').then((module) => ({ Component: module.RootAdminLoadDocumentPage })),
  managePricing: () => import('@/features/root-admin/root-admin-pricing-page').then((module) => ({ Component: module.RootAdminPricingPage })),
};

/** The module of every frame in the registry, loaded the same way. */
export const FRAME_MODULES: Record<FrameKey, () => Promise<LoadedRoute>> = {
  manageSport: () => import('@/features/root-admin/manage-sport-route').then((module) => ({ Component: module.ManageSportRoute })),
  manageLeague: () => import('@/features/root-admin/league-page-layout').then((module) => ({ Component: module.LeaguePageLayout })),
  manageEventRead: () => import('@/features/root-admin/manage-sport-event-route').then((module) => ({ Component: module.ManageSportEventRoute })),
  manageEvent: () => import('@/features/root-admin/event-page-layout').then((module) => ({ Component: module.EventPageLayout })),
};
