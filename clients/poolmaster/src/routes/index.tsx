import { createBrowserRouter, Navigate } from 'react-router';
import { AuthHomePage } from '@/features/auth/auth-home-page';
import { AppShell } from '@/features/app-shell/app-shell';
import { NotFoundPage } from '@/features/app-shell/not-found-page';
import { CanonicalLeagueCode } from '@/features/leagues/canonical-league-code';
import { CUSTOMER_LEAGUES_PATH, CUSTOMER_USERS_PATH, FINDINGS_PATH, PRICING_PATH, PROVIDERS_PATH, SPORTS_PATH } from '@/features/root-admin/manage-navigation';
import {
  LegacyContestCreateRedirect,
  LegacyContestHistoryRedirect,
  LegacyContestManageRedirect,
  LegacyContestTypesRedirect,
  LegacyEditLeagueRedirect,
  LegacyFindingsRedirect,
  LegacyRunEventSyncRedirect,
  LegacyJoinInviteRedirect,
  LegacyLeagueContestsRedirect,
  LegacyLeagueEntriesRedirect,
  TeamPageYearLinkRedirect,
  LegacyManageContestsRedirect,
  LegacyManageSyncRedirect,
  LegacyManageUserRedirect,
  LegacyUpcomingStartsRedirect,
} from './legacy-redirects';
import { LoadingState } from '@/features/shared/ui';
import { CommissionerRouteGuard, MemberRouteGuard, RootAdminRouteGuard } from './route-guards';

/**
 * Each page route's module loads on its first visit (#115), through the router's `lazy`, so a
 * visitor downloads only the pages they open. The router fetches it while it matches, so the current page stays on screen until the
 * next is ready. Every export of a page module is loaded this way, redirects included: one static
 * import of the module would pull it back into the entry chunk. The shell, the landing page, the
 * 404 page, the guards and the legacy redirects stay static: they are needed on first paint or tiny.
 */
export const router = createBrowserRouter([
  {
    path: '/',
    element: <AppShell />,
    // A first load straight onto a lazy page shows this until its module arrives.
    hydrateFallbackElement: <LoadingState testId="route-loading" />,
    children: [
      {
        index: true,
        element: <AuthHomePage />,
      },
      {
        path: 'how-to-play',
        lazy: () => import('@/features/contest-types/how-to-play-page').then((module) => ({ Component: module.HowToPlayPage })),
      },
      {
        path: 'plans',
        lazy: () => import('@/features/plans/public-plans-page').then((module) => ({ Component: module.PublicPlansPage })),
      },
      {
        // A contest-type page, not an event page (#2507): its address was kept (ux-rules §13 item 7).
        path: 'play/clutch-card',
        lazy: () => import('@/features/clutch-card/clutch-card-page').then((module) => ({ Component: module.ClutchCardPage })),
      },
      {
        path: 'play/:sportUrlSegment/:sportLeagueUrlSegment/:urlSegment',
        lazy: () => import('@/features/event-pages/event-page').then((module) => ({ Component: module.EventPage })),
      },
      {
        // The address before the league was in it (#2466) moves to the page's own path.
        path: 'play/:sportUrlSegment/:urlSegment',
        lazy: () => import('@/features/event-pages/event-page').then((module) => ({ Component: module.EventPageAtSportAddress })),
      },
      {
        path: 'start',
        lazy: () => import('@/features/event-pages/start-page').then((module) => ({ Component: module.StartPage })),
      },
      {
        path: 'forgot-password',
        lazy: () => import('@/features/auth/forgot-password-page').then((module) => ({ Component: module.ForgotPasswordPage })),
      },
      {
        path: 'reset-password',
        lazy: () => import('@/features/auth/reset-password-page').then((module) => ({ Component: module.ResetPasswordPage })),
      },
      {
        path: 'undo-email-change',
        lazy: () => import('@/features/auth/undo-email-change-page').then((module) => ({ Component: module.UndoEmailChangePage })),
      },
      {
        path: 'email/unsubscribe',
        lazy: () => import('@/features/account/email-unsubscribe-page').then((module) => ({ Component: module.EmailUnsubscribePage })),
      },
      {
        path: 'invite/:inviteCode',
        lazy: () => import('@/features/leagues/join-league-page').then((module) => ({ Component: module.JoinLeaguePage })),
      },
      {
        path: 'team-invite/:inviteCode',
        lazy: () => import('@/features/teams/join-team-owner-page').then((module) => ({ Component: module.JoinTeamOwnerPage })),
      },
      {
        path: 'join/:inviteCode',
        element: <LegacyJoinInviteRedirect />,
      },
      {
        element: <MemberRouteGuard />,
        children: [
          {
            path: 'welcome',
            lazy: () => import('@/features/leagues/leagues-page').then((module) => ({ Component: module.WelcomePage })),
          },
          {
            path: 'leagues',
            element: <Navigate replace to="/welcome" />,
          },
          {
            path: 'my-leagues',
            element: <Navigate replace to="/welcome" />,
          },
          {
            path: 'my-account',
            lazy: () => import('@/features/account/my-account/my-account-page').then((module) => ({ Component: module.MyAccountPage })),
          },
          {
            path: 'users/:userId',
            lazy: () => import('@/features/account/user-page-redirect').then((module) => ({ Component: module.UserPageRedirect })),
          },
          {
            path: 'league/:leagueCode',
            lazy: async () => {
              const { LeagueHomePage } = await import('@/features/leagues/league-home-page');
              return { element: <CanonicalLeagueCode><LeagueHomePage /></CanonicalLeagueCode> };
            },
          },
          {
            path: 'league/:leagueCode/admin',
            element: <CommissionerRouteGuard />,
            children: [
              {
                lazy: () => import('@/features/leagues/commissioner-tools-layout').then((module) => ({ Component: module.CommissionerToolsLayout })),
                children: [
                  {
                    index: true,
                    lazy: () => import('@/features/leagues/league-settings-page').then((module) => ({ Component: module.LeagueSettingsPage })),
                  },
                  {
                    path: 'edit',
                    element: <LegacyEditLeagueRedirect />,
                  },
                  {
                    path: 'championships/edit',
                    lazy: () => import('@/features/championships/edit-championship-settings-page').then((module) => ({ Component: module.EditChampionshipSettingsPage })),
                  },
                  {
                    path: 'event-emails/edit',
                    lazy: () => import('@/features/leagues/edit-event-emails-page').then((module) => ({ Component: module.EditEventEmailsPage })),
                  },
                  {
                    path: 'plan',
                    lazy: () => import('@/features/plans/league-plan-page').then((module) => ({ Component: module.LeaguePlanPage })),
                  },
                  {
                    path: 'plan/edit',
                    lazy: () => import('@/features/plans/league-plan-page').then((module) => ({ Component: module.LeaguePlanEditRedirect })),
                  },
                  {
                    path: 'teams',
                    lazy: () => import('@/features/teams/manage-teams-page').then((module) => ({ Component: module.ManageTeamsPage })),
                  },
                  {
                    path: 'teams/:teamId',
                    lazy: () => import('@/features/teams/manage-team-page').then((module) => ({ Component: module.ManageTeamPage })),
                  },
                  {
                    path: 'teams/:teamId/edit',
                    lazy: () => import('@/features/teams/admin-edit-team-page').then((module) => ({ Component: module.AdminEditTeamPage })),
                  },
                  {
                    path: 'invites',
                    lazy: () => import('@/features/teams/invites-page').then((module) => ({ Component: module.InvitesPage })),
                  },
                  {
                    path: 'contests',
                    lazy: () => import('@/features/contests/manage-contests-page').then((module) => ({ Component: module.ManageContestsPage })),
                  },
                  {
                    path: 'contests/new',
                    lazy: () => import('@/features/contests/create-contest/create-contest-list-page').then((module) => ({ Component: module.CreateContestListPage })),
                  },
                  {
                    path: 'contests/new/:sportEventId',
                    lazy: () => import('@/features/contests/create-contest/create-contest-page').then((module) => ({ Component: module.CreateContestPage })),
                  },
                  {
                    path: 'contest-types',
                    lazy: () => import('@/features/contest-types/league-contest-types-page').then((module) => ({ Component: module.LeagueContestTypesPage })),
                  },
                  {
                    path: 'contests/:contestId',
                    lazy: () => import('@/features/contests/manage-contest-page').then((module) => ({ Component: module.ManageContestPage })),
                  },
                  {
                    path: 'contests/:contestId/edit',
                    lazy: () => import('@/features/contests/edit-contest-page').then((module) => ({ Component: module.EditContestPage })),
                  },
                ],
              },
            ],
          },
          {
            path: 'league/:leagueCode/contests/new',
            element: <LegacyContestCreateRedirect />,
          },
          {
            path: 'league/:leagueCode/contests/:contestId/manage',
            element: <LegacyContestManageRedirect />,
          },
          {
            path: 'league/:leagueCode/team',
            element: <TeamPageYearLinkRedirect />,
            children: [{ index: true, lazy: () => import('@/features/teams/my-team-page').then((module) => ({ Component: module.MyTeamPage })) }],
          },
          {
            path: 'league/:leagueCode/team/edit',
            lazy: () => import('@/features/teams/my-team-edit-page').then((module) => ({ Component: module.MyTeamEditPage })),
          },
          {
            path: 'league/:leagueCode/teams/:teamId',
            element: <TeamPageYearLinkRedirect />,
            children: [{ index: true, lazy: () => import('@/features/teams/team-page').then((module) => ({ Component: module.TeamPage })) }],
          },
          {
            // pool-master-dxd.13 — MyEntriesPage was folded into the per-contest
            // Contest Board. Old /entries deep-links redirect to League Home.
            path: 'league/:leagueCode/entries',
            element: <LegacyLeagueEntriesRedirect />,
          },
          {
            path: 'league/:leagueCode/history',
            lazy: () => import('@/features/championships/all-years-page').then((module) => ({ Component: module.AllYearsPage })),
          },
          {
            path: 'league/:leagueCode/history/teams/:teamId',
            lazy: () => import('@/features/championships/team-all-time-page').then((module) => ({ Component: module.TeamAllTimePage })),
          },
          {
            path: 'league/:leagueCode/teams',
            lazy: () => import('@/features/teams/teams-page').then((module) => ({ Component: module.TeamsPage })),
          },
          {
            path: 'league/:leagueCode/championships',
            lazy: () => import('@/features/championships/championships-layout').then((module) => ({ Component: module.ChampionshipsRedirect })),
          },
          {
            path: 'league/:leagueCode/championships/:year',
            lazy: () => import('@/features/championships/championships-layout').then((module) => ({ Component: module.ChampionshipsLayout })),
            children: [
              {
                index: true,
                lazy: () => import('@/features/championships/championship-page').then((module) => ({ Component: module.ChampionshipPage })),
              },
              {
                path: 'trophies',
                lazy: () => import('@/features/championships/trophy-case-page').then((module) => ({ Component: module.TrophyCasePage })),
              },
              {
                path: 'teams',
                lazy: () => import('@/features/championships/team-year-redirect').then((module) => ({ Component: module.TeamYearRedirect })),
              },
              {
                path: 'teams/:teamId',
                lazy: () => import('@/features/championships/team-year-page').then((module) => ({ Component: module.TeamYearPage })),
              },
              {
                path: 'race',
                lazy: () => import('@/features/championships/points-race-page').then((module) => ({ Component: module.PointsRacePage })),
              },
              {
                path: 'race/cups/:cupId',
                lazy: () => import('@/features/championships/points-race-page').then((module) => ({ Component: module.PointsRacePage })),
              },
              {
                path: 'race/cups/:cupId/squads/:squadId',
                lazy: () => import('@/features/championships/cup-squad-points-page').then((module) => ({ Component: module.CupSquadPointsPage })),
              },
              // Links from before cups had ids of their own named the sports league (#2036).
              {
                path: 'race/:sportLeagueId',
                lazy: () => import('@/features/championships/points-race-page').then((module) => ({ Component: module.PointsRaceOldLinkRedirect })),
              },
              {
                path: 'race/:sportLeagueId/squads/:squadId',
                lazy: () => import('@/features/championships/points-race-page').then((module) => ({ Component: module.PointsRaceOldLinkRedirect })),
              },
            ],
          },
          {
            path: 'league/:leagueCode/contest-types',
            element: <LegacyContestTypesRedirect />,
          },
          {
            // The Contests tab folded into Home, its Past view into My team (#1763).
            path: 'league/:leagueCode/contests',
            element: <LegacyLeagueContestsRedirect />,
          },
          {
            path: 'league/:leagueCode/contests/manage',
            element: <LegacyManageContestsRedirect />,
          },
          {
            path: 'league/:leagueCode/contests/history',
            element: <LegacyContestHistoryRedirect />,
          },
          {
            path: 'league/:leagueCode/contests/:contestId',
            lazy: () => import('@/features/contests/contest-page').then((module) => ({ Component: module.ContestPage })),
          },
          {
            path: 'league/:leagueCode/contests/:contestId/leaderboard',
            lazy: () => import('@/features/contests/contest-page').then((module) => ({ Component: module.ContestLeaderboardRedirect })),
          },
          {
            path: 'league/:leagueCode/contests/:contestId/leaderboard/:entryId',
            lazy: () => import('@/features/contests/bracket-standing-page').then((module) => ({ Component: module.BracketStandingPage })),
          },
          {
            path: 'league/:leagueCode/contests/:contestId/entries/:entryId',
            lazy: () => import('@/features/contests/contest-entry-page').then((module) => ({ Component: module.ContestEntryPage })),
          },
          {
            path: 'contests/:contestId/entries/:entryId',
            lazy: () => import('@/features/contests/contest-entry-league-redirect').then((module) => ({ Component: module.ContestEntryLeagueRedirect })),
          },
        ],
      },
      {
        path: 'contests',
        element: <Navigate replace to="/welcome" />,
      },
      {
        // Signed-out and still-loading visitors are the member guard's; the root-admin guard
        // adds only its own check.
        element: <MemberRouteGuard />,
        children: [
          {
            element: <RootAdminRouteGuard />,
            children: [
              {
                path: 'manage',
                lazy: () => import('@/features/root-admin/root-admin-manage-layout').then((module) => ({ Component: module.RootAdminManageLayout })),
                children: [
                  {
                    index: true,
                    lazy: () => import('@/features/root-admin/root-admin-manage-layout').then((module) => ({ Component: module.ManageLandingRedirect })),
                  },
                  {
                    path: 'legacy',
                    lazy: () => import('@/features/root-admin/root-admin-manage-layout').then((module) => ({ Component: module.ManageLandingRedirect })),
                  },
                  {
                    // The old contest template pages; each league's templates are on its League
                    // page's Contest templates dialog, the one place to edit them (#1866, #2010).
                    path: 'content-configuration/*',
                    element: <Navigate replace to={SPORTS_PATH} />,
                  },
                  {
                    // The old event list; each league's events are on its League page (#1866).
                    path: 'events',
                    element: <Navigate replace to={SPORTS_PATH} />,
                  },
                  {
                    // Every sport league in one grid (#1848); Manage lands on Findings (#3308).
                    path: 'sports',
                    lazy: () => import('@/features/root-admin/root-admin-sports-page').then((module) => ({ Component: module.RootAdminSportsPage })),
                  },
                  { path: 'sports/profiles', lazy: () => import('@/features/root-admin/root-admin-profiles-page').then((module) => ({ Component: module.RootAdminProfilesPage })) },
                  { path: 'sports/championship-years', lazy: () => import('@/features/root-admin/root-admin-championship-years-page').then((module) => ({ Component: module.RootAdminChampionshipYearsPage })) },
                  // Upcoming starts became Findings' Starting soon tab (#3308).
                  { path: 'sports/upcoming-starts', element: <LegacyUpcomingStartsRedirect /> },
                  {
                    path: 'sports/:sport',
                    lazy: () => import('@/features/root-admin/manage-sport-route').then((module) => ({ Component: module.ManageSportRoute })),
                    children: [
                      // A sport's own entry and its old league list now open the Sports page (#1848).
                      { index: true, element: <Navigate replace to={SPORTS_PATH} /> },
                      { path: 'leagues', element: <Navigate replace to={SPORTS_PATH} /> },
                      {
                        // A sport league's own page and its tabs (#1866).
                        path: 'leagues/:leagueId',
                        lazy: () => import('@/features/root-admin/league-page-layout').then((module) => ({ Component: module.LeaguePageLayout })),
                        children: [
                          { index: true, element: <Navigate replace to="events" /> },
                          { path: 'events', lazy: () => import('@/features/root-admin/league-events-tab').then((module) => ({ Component: module.LeagueEventsTab })) },
                          { path: 'participants', lazy: () => import('@/features/root-admin/league-participants-tab').then((module) => ({ Component: module.LeagueParticipantsTab })) },
                          { path: 'activity', lazy: () => import('@/features/root-admin/league-activity-tab').then((module) => ({ Component: module.LeagueActivityTab })) },
                          { path: 'contest-templates', lazy: () => import('@/features/root-admin/league-contest-templates-tab').then((module) => ({ Component: module.LeagueContestTemplatesTab })) },
                          { path: 'structure', lazy: () => import('@/features/root-admin/league-structure-tab').then((module) => ({ Component: module.LeagueStructureTab })) },
                          // Its old edit page: the settings are the ⚙ dialog on the page now.
                          { path: 'edit', element: <Navigate replace to=".." relative="path" /> },
                        ],
                      },
                      // The sport-wide event and participant lists gave way to each league's page (#1866).
                      { path: 'events', element: <Navigate replace to={SPORTS_PATH} /> },
                      {
                        path: 'events/:eventId',
                        lazy: () => import('@/features/root-admin/manage-sport-event-route').then((module) => ({ Component: module.ManageSportEventRoute })),
                        children: [
                          {
                            // An event's own page and its tabs (#1890).
                            lazy: () => import('@/features/root-admin/event-page-layout').then((module) => ({ Component: module.EventPageLayout })),
                            children: [
                              { index: true, element: <Navigate replace to="field" /> },
                              { path: 'field', lazy: () => import('@/features/root-admin/event-field-tab').then((module) => ({ Component: module.EventFieldTab })) },
                              { path: 'slots', lazy: () => import('@/features/root-admin/event-slots-tab').then((module) => ({ Component: module.EventSlotsTab })) },
                              { path: 'rounds', lazy: () => import('@/features/root-admin/event-rounds-tab').then((module) => ({ Component: module.EventRoundsTab })) },
                              { path: 'contests', lazy: () => import('@/features/root-admin/event-contests-tab').then((module) => ({ Component: module.EventContestsTab })) },
                              { path: 'activity', lazy: () => import('@/features/root-admin/event-activity-tab').then((module) => ({ Component: module.EventActivityTab })) },
                              // Its old tiers page: tiers and prices are on the Field tab, corrected per participant.
                              { path: 'tiers', element: <Navigate replace to="../field" relative="path" /> },
                              // Its old schedule page, kept as a redirect for old links: each round's ⤢ dialog reschedules it.
                              { path: 'schedule', element: <Navigate replace to="../rounds" relative="path" /> },
                              // Its old edit page: the details are the ⚙ dialog on the page now.
                              { path: 'edit', element: <Navigate replace to="../field" relative="path" /> },
                              // Its old results page: results are on the Rounds and matches tab.
                              { path: 'results', element: <Navigate replace to="../rounds" relative="path" /> },
                            ],
                          },
                        ],
                      },
                      // A participant's old page opens its league's Participants tab (#1866).
                      { path: 'participants/:participantId/*', lazy: () => import('@/features/root-admin/participant-link-redirect').then((module) => ({ Component: module.ParticipantLinkRedirect })) },
                      { path: 'participants', element: <Navigate replace to={SPORTS_PATH} /> },
                    ],
                  },
                  { path: 'customers', element: <Navigate replace to={CUSTOMER_LEAGUES_PATH} /> },
                  { path: 'customers/leagues', lazy: () => import('@/features/root-admin/root-admin-customer-leagues-page').then((module) => ({ Component: module.RootAdminCustomerLeaguesPage })) },
                  { path: 'customers/users', lazy: () => import('@/features/root-admin/root-admin-customer-users-page').then((module) => ({ Component: module.RootAdminCustomerUsersPage })) },
                  // The Leagues and Users pages, and each user's page, became Customers (#1883).
                  { path: 'leagues', element: <Navigate replace to={CUSTOMER_LEAGUES_PATH} /> },
                  { path: 'users', element: <Navigate replace to={CUSTOMER_USERS_PATH} /> },
                  { path: 'users/:userId', element: <LegacyManageUserRedirect /> },
                  {
                    path: 'plans',
                    lazy: () => import('@/features/root-admin/root-admin-plans-page').then((module) => ({ Component: module.RootAdminPlansPage })),
                  },
                  {
                    path: 'activity',
                    lazy: () => import('@/features/root-admin/root-admin-activity-page').then((module) => ({ Component: module.RootAdminActivityPage })),
                  },
                  {
                    // The sync run history page became Activity, and its tools moved under Providers (#1887).
                    path: 'sync/*',
                    element: <LegacyManageSyncRedirect />,
                  },
                  {
                    path: 'notifications',
                    lazy: () => import('@/features/root-admin/root-admin-notifications-page').then((module) => ({ Component: module.RootAdminNotificationsPage })),
                  },
                  {
                    // Every settings group has its own page now; Pricing took the last (#1886).
                    path: 'settings',
                    element: <Navigate replace to={PRICING_PATH} />,
                  },
                  {
                    // The schedule moved to the Providers page (#1873).
                    path: 'settings/ingestion-schedule',
                    element: <Navigate replace to={PROVIDERS_PATH} />,
                  },
                  {
                    // Findings (#3308): the root admin's start page, its Open tab and its Starting soon tab.
                    path: 'findings',
                    lazy: () => import('@/features/root-admin/root-admin-sync-findings-page').then((module) => ({ Component: module.RootAdminSyncFindingsPage })),
                  },
                  {
                    path: 'findings/starting-soon',
                    lazy: () => import('@/features/root-admin/root-admin-starting-soon-page').then((module) => ({ Component: module.RootAdminStartingSoonPage })),
                  },
                  {
                    path: 'findings/:findingId/map-participant',
                    lazy: () => import('@/features/root-admin/root-admin-map-finding-participant-page').then((module) => ({ Component: module.RootAdminMapFindingParticipantPage })),
                  },
                  {
                    path: 'providers',
                    lazy: () => import('@/features/root-admin/root-admin-providers-page').then((module) => ({ Component: module.RootAdminProvidersPage })),
                  },
                  {
                    // Run event sync was removed (#3282); an event's Syncs rows run its syncs.
                    path: 'providers/run-event-sync',
                    element: <LegacyRunEventSyncRedirect />,
                  },
                  {
                    path: 'providers/load-document',
                    lazy: () => import('@/features/root-admin/root-admin-load-document-page').then((module) => ({ Component: module.RootAdminLoadDocumentPage })),
                  },
                  {
                    // Findings moved from under Providers to its own menu item (#3308).
                    path: 'providers/findings/*',
                    element: <LegacyFindingsRedirect />,
                  },
                  {
                    // The old Unmapped participants list and its map links became findings (#1999).
                    path: 'providers/unmapped-participants/*',
                    element: <Navigate replace to={FINDINGS_PATH} />,
                  },
                  {
                    path: 'pricing',
                    lazy: () => import('@/features/root-admin/root-admin-pricing-page').then((module) => ({ Component: module.RootAdminPricingPage })),
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        path: '*',
        element: <NotFoundPage />,
      },
    ],
  },
]);
