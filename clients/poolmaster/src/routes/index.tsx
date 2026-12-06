import type { ComponentType } from 'react';
import { createBrowserRouter, Navigate } from 'react-router';
import { AuthHomePage } from '@/features/auth/auth-home-page';
import { AppShell } from '@/features/app-shell/app-shell';
import { NotFoundPage } from '@/features/app-shell/not-found-page';
import { CanonicalLeagueCode } from '@/features/leagues/canonical-league-code';
import { CUSTOMER_LEAGUES_PATH, CUSTOMER_USERS_PATH, PRICING_PATH, PROVIDERS_PATH, SPORTS_PATH, SYNC_FINDINGS_PATH } from '@/features/root-admin/manage-navigation';
import {
  LegacyContestCreateRedirect,
  LegacyContestHistoryRedirect,
  LegacyContestManageRedirect,
  LegacyContestTypesRedirect,
  LegacyEditLeagueRedirect,
  LegacyJoinInviteRedirect,
  LegacyLeagueContestsRedirect,
  LegacyLeagueEntriesRedirect,
  LegacyManageContestsRedirect,
  LegacyManageSyncRedirect,
  LegacyManageUserRedirect,
} from './legacy-redirects';
import { LoadingState } from '@/features/shared/ui';
import { CommissionerRouteGuard, MemberRouteGuard, RootAdminRouteGuard } from './route-guards';

/**
 * A route whose page module loads on its first visit (#115), so a visitor downloads only the pages
 * they open. The router fetches it while it matches, so the current page stays on screen until the
 * next is ready. Every export of a page module is loaded this way, redirects included: one static
 * import of the module would pull it back into the entry chunk. The shell, the landing page, the
 * 404 page, the guards and the legacy redirects stay static: they are needed on first paint or tiny.
 */
function page<Name extends string>(load: () => Promise<Record<Name, ComponentType>>, name: Name): () => Promise<{ Component: ComponentType }> {
  return async () => ({ Component: (await load())[name] });
}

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
        lazy: page(() => import('@/features/contest-types/how-to-play-page'), 'HowToPlayPage'),
      },
      {
        path: 'plans',
        lazy: page(() => import('@/features/plans/public-plans-page'), 'PublicPlansPage'),
      },
      {
        // A contest-type page, not an event page (#2507): its address was kept (ux-rules §13 item 7).
        path: 'play/clutch-card',
        lazy: page(() => import('@/features/clutch-card/clutch-card-page'), 'ClutchCardPage'),
      },
      {
        path: 'play/:sportUrlSegment/:sportLeagueUrlSegment/:urlSegment',
        lazy: page(() => import('@/features/event-pages/event-page'), 'EventPage'),
      },
      {
        // The address before the league was in it (#2466) moves to the page's own path.
        path: 'play/:sportUrlSegment/:urlSegment',
        lazy: page(() => import('@/features/event-pages/event-page'), 'EventPageAtSportAddress'),
      },
      {
        path: 'start',
        lazy: page(() => import('@/features/event-pages/start-page'), 'StartPage'),
      },
      {
        path: 'forgot-password',
        lazy: page(() => import('@/features/auth/forgot-password-page'), 'ForgotPasswordPage'),
      },
      {
        path: 'reset-password',
        lazy: page(() => import('@/features/auth/reset-password-page'), 'ResetPasswordPage'),
      },
      {
        path: 'undo-email-change',
        lazy: page(() => import('@/features/auth/undo-email-change-page'), 'UndoEmailChangePage'),
      },
      {
        path: 'email/unsubscribe',
        lazy: page(() => import('@/features/account/email-unsubscribe-page'), 'EmailUnsubscribePage'),
      },
      {
        path: 'invite/:inviteCode',
        lazy: page(() => import('@/features/leagues/join-league-page'), 'JoinLeaguePage'),
      },
      {
        path: 'team-invite/:inviteCode',
        lazy: page(() => import('@/features/teams/join-team-owner-page'), 'JoinTeamOwnerPage'),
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
            lazy: page(() => import('@/features/leagues/leagues-page'), 'WelcomePage'),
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
            lazy: page(() => import('@/features/account/my-account/my-account-page'), 'MyAccountPage'),
          },
          {
            path: 'users/:userId',
            lazy: page(() => import('@/features/account/user-page-redirect'), 'UserPageRedirect'),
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
                lazy: page(() => import('@/features/leagues/commissioner-tools-layout'), 'CommissionerToolsLayout'),
                children: [
                  {
                    index: true,
                    lazy: page(() => import('@/features/leagues/league-settings-page'), 'LeagueSettingsPage'),
                  },
                  {
                    path: 'edit',
                    element: <LegacyEditLeagueRedirect />,
                  },
                  {
                    path: 'championships/edit',
                    lazy: page(() => import('@/features/championships/edit-championship-settings-page'), 'EditChampionshipSettingsPage'),
                  },
                  {
                    path: 'event-emails/edit',
                    lazy: page(() => import('@/features/leagues/edit-event-emails-page'), 'EditEventEmailsPage'),
                  },
                  {
                    path: 'plan',
                    lazy: page(() => import('@/features/plans/league-plan-page'), 'LeaguePlanPage'),
                  },
                  {
                    path: 'plan/edit',
                    lazy: page(() => import('@/features/plans/league-plan-page'), 'LeaguePlanEditRedirect'),
                  },
                  {
                    path: 'teams',
                    lazy: page(() => import('@/features/teams/manage-teams-page'), 'ManageTeamsPage'),
                  },
                  {
                    path: 'teams/:teamId',
                    lazy: page(() => import('@/features/teams/manage-team-page'), 'ManageTeamPage'),
                  },
                  {
                    path: 'teams/:teamId/edit',
                    lazy: page(() => import('@/features/teams/admin-edit-team-page'), 'AdminEditTeamPage'),
                  },
                  {
                    path: 'invites',
                    lazy: page(() => import('@/features/teams/invites-page'), 'InvitesPage'),
                  },
                  {
                    path: 'contests',
                    lazy: page(() => import('@/features/contests/manage-contests-page'), 'ManageContestsPage'),
                  },
                  {
                    path: 'contests/new',
                    lazy: page(() => import('@/features/contests/create-contest/create-contest-page'), 'CreateContestPage'),
                  },
                  {
                    path: 'contest-types',
                    lazy: page(() => import('@/features/contest-types/league-contest-types-page'), 'LeagueContestTypesPage'),
                  },
                  {
                    path: 'contests/:contestId',
                    lazy: page(() => import('@/features/contests/manage-contest-page'), 'ManageContestPage'),
                  },
                  {
                    path: 'contests/:contestId/edit',
                    lazy: page(() => import('@/features/contests/edit-contest-page'), 'EditContestPage'),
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
            lazy: page(() => import('@/features/teams/my-team-page'), 'MyTeamPage'),
          },
          {
            path: 'league/:leagueCode/team/edit',
            lazy: page(() => import('@/features/teams/my-team-edit-page'), 'MyTeamEditPage'),
          },
          {
            path: 'league/:leagueCode/teams/:teamId',
            lazy: page(() => import('@/features/teams/team-page'), 'TeamPage'),
          },
          {
            // pool-master-dxd.13 — MyEntriesPage was folded into the per-contest
            // Contest Board. Old /entries deep-links redirect to League Home.
            path: 'league/:leagueCode/entries',
            element: <LegacyLeagueEntriesRedirect />,
          },
          {
            path: 'league/:leagueCode/history',
            lazy: page(() => import('@/features/championships/all-years-page'), 'AllYearsPage'),
          },
          {
            path: 'league/:leagueCode/teams',
            lazy: page(() => import('@/features/teams/teams-page'), 'TeamsPage'),
          },
          {
            path: 'league/:leagueCode/championships',
            lazy: page(() => import('@/features/championships/championships-layout'), 'ChampionshipsRedirect'),
          },
          {
            path: 'league/:leagueCode/championships/:year',
            lazy: page(() => import('@/features/championships/championships-layout'), 'ChampionshipsLayout'),
            children: [
              {
                index: true,
                lazy: page(() => import('@/features/championships/championship-page'), 'ChampionshipPage'),
              },
              {
                path: 'trophies',
                lazy: page(() => import('@/features/championships/trophy-case-page'), 'TrophyCasePage'),
              },
              {
                path: 'race',
                lazy: page(() => import('@/features/championships/points-race-page'), 'PointsRacePage'),
              },
              {
                path: 'race/cups/:cupId',
                lazy: page(() => import('@/features/championships/points-race-page'), 'PointsRacePage'),
              },
              {
                path: 'race/cups/:cupId/squads/:squadId',
                lazy: page(() => import('@/features/championships/cup-squad-points-page'), 'CupSquadPointsPage'),
              },
              // Links from before cups had ids of their own named the sports league (#2036).
              {
                path: 'race/:sportLeagueId',
                lazy: page(() => import('@/features/championships/points-race-page'), 'PointsRaceOldLinkRedirect'),
              },
              {
                path: 'race/:sportLeagueId/squads/:squadId',
                lazy: page(() => import('@/features/championships/points-race-page'), 'PointsRaceOldLinkRedirect'),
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
            lazy: page(() => import('@/features/contests/contest-page'), 'ContestPage'),
          },
          {
            path: 'league/:leagueCode/contests/:contestId/leaderboard',
            lazy: page(() => import('@/features/contests/contest-page'), 'ContestLeaderboardRedirect'),
          },
          {
            path: 'league/:leagueCode/contests/:contestId/entries/:entryId',
            lazy: page(() => import('@/features/contests/contest-entry-page'), 'ContestEntryPage'),
          },
          {
            path: 'contests/:contestId/entries/:entryId',
            lazy: page(() => import('@/features/contests/contest-entry-league-redirect'), 'ContestEntryLeagueRedirect'),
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
                lazy: page(() => import('@/features/root-admin/root-admin-manage-layout'), 'RootAdminManageLayout'),
                children: [
                  {
                    index: true,
                    lazy: page(() => import('@/features/root-admin/root-admin-manage-layout'), 'ManageLandingRedirect'),
                  },
                  {
                    path: 'legacy',
                    lazy: page(() => import('@/features/root-admin/root-admin-manage-layout'), 'ManageLandingRedirect'),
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
                    // Every sport league in one grid, Manage's landing page (#1848).
                    path: 'sports',
                    lazy: page(() => import('@/features/root-admin/root-admin-sports-page'), 'RootAdminSportsPage'),
                  },
                  { path: 'sports/profiles', lazy: page(() => import('@/features/root-admin/root-admin-profiles-page'), 'RootAdminProfilesPage') },
                  {
                    path: 'sports/:sport',
                    lazy: page(() => import('@/features/root-admin/manage-sport-route'), 'ManageSportRoute'),
                    children: [
                      // A sport's own entry and its old league list now open the Sports page (#1848).
                      { index: true, element: <Navigate replace to={SPORTS_PATH} /> },
                      { path: 'leagues', element: <Navigate replace to={SPORTS_PATH} /> },
                      {
                        // A sport league's own page and its tabs (#1866).
                        path: 'leagues/:leagueId',
                        lazy: page(() => import('@/features/root-admin/league-page-layout'), 'LeaguePageLayout'),
                        children: [
                          { index: true, element: <Navigate replace to="events" /> },
                          { path: 'events', lazy: page(() => import('@/features/root-admin/league-events-tab'), 'LeagueEventsTab') },
                          { path: 'participants', lazy: page(() => import('@/features/root-admin/league-participants-tab'), 'LeagueParticipantsTab') },
                          { path: 'activity', lazy: page(() => import('@/features/root-admin/league-activity-tab'), 'LeagueActivityTab') },
                          { path: 'contest-templates', lazy: page(() => import('@/features/root-admin/league-contest-templates-tab'), 'LeagueContestTemplatesTab') },
                          { path: 'structure', lazy: page(() => import('@/features/root-admin/league-structure-tab'), 'LeagueStructureTab') },
                          // Its old edit page: the settings are the ⚙ dialog on the page now.
                          { path: 'edit', element: <Navigate replace to=".." relative="path" /> },
                        ],
                      },
                      // The sport-wide event and participant lists gave way to each league's page (#1866).
                      { path: 'events', element: <Navigate replace to={SPORTS_PATH} /> },
                      { path: 'events/new', lazy: page(() => import('@/features/root-admin/root-admin-sport-event-create-page'), 'RootAdminSportEventCreatePage') },
                      {
                        path: 'events/:eventId',
                        lazy: page(() => import('@/features/root-admin/manage-sport-event-route'), 'ManageSportEventRoute'),
                        children: [
                          {
                            // An event's own page and its tabs (#1890).
                            lazy: page(() => import('@/features/root-admin/event-page-layout'), 'EventPageLayout'),
                            children: [
                              { index: true, element: <Navigate replace to="field" /> },
                              { path: 'field', lazy: page(() => import('@/features/root-admin/event-field-tab'), 'EventFieldTab') },
                              { path: 'slots', lazy: page(() => import('@/features/root-admin/event-slots-tab'), 'EventSlotsTab') },
                              { path: 'rounds', lazy: page(() => import('@/features/root-admin/event-rounds-tab'), 'EventRoundsTab') },
                              { path: 'contests', lazy: page(() => import('@/features/root-admin/event-contests-tab'), 'EventContestsTab') },
                              { path: 'activity', lazy: page(() => import('@/features/root-admin/event-activity-tab'), 'EventActivityTab') },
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
                      { path: 'participants/:participantId/*', lazy: page(() => import('@/features/root-admin/participant-link-redirect'), 'ParticipantLinkRedirect') },
                      { path: 'participants', element: <Navigate replace to={SPORTS_PATH} /> },
                    ],
                  },
                  { path: 'customers', element: <Navigate replace to={CUSTOMER_LEAGUES_PATH} /> },
                  { path: 'customers/leagues', lazy: page(() => import('@/features/root-admin/root-admin-customer-leagues-page'), 'RootAdminCustomerLeaguesPage') },
                  { path: 'customers/users', lazy: page(() => import('@/features/root-admin/root-admin-customer-users-page'), 'RootAdminCustomerUsersPage') },
                  // The Leagues and Users pages, and each user's page, became Customers (#1883).
                  { path: 'leagues', element: <Navigate replace to={CUSTOMER_LEAGUES_PATH} /> },
                  { path: 'users', element: <Navigate replace to={CUSTOMER_USERS_PATH} /> },
                  { path: 'users/:userId', element: <LegacyManageUserRedirect /> },
                  {
                    path: 'plans',
                    lazy: page(() => import('@/features/root-admin/root-admin-plans-page'), 'RootAdminPlansPage'),
                  },
                  {
                    path: 'activity',
                    lazy: page(() => import('@/features/root-admin/root-admin-activity-page'), 'RootAdminActivityPage'),
                  },
                  {
                    // The sync run history page became Activity, and its tools moved under Providers (#1887).
                    path: 'sync/*',
                    element: <LegacyManageSyncRedirect />,
                  },
                  {
                    path: 'notifications',
                    lazy: page(() => import('@/features/root-admin/root-admin-notifications-page'), 'RootAdminNotificationsPage'),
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
                    path: 'providers',
                    lazy: page(() => import('@/features/root-admin/root-admin-providers-page'), 'RootAdminProvidersPage'),
                  },
                  {
                    path: 'providers/run-event-sync',
                    lazy: page(() => import('@/features/root-admin/root-admin-run-event-sync-page'), 'RootAdminRunEventSyncPage'),
                  },
                  {
                    path: 'providers/findings',
                    lazy: page(() => import('@/features/root-admin/root-admin-sync-findings-page'), 'RootAdminSyncFindingsPage'),
                  },
                  {
                    path: 'providers/findings/:findingId/map-participant',
                    lazy: page(() => import('@/features/root-admin/root-admin-map-finding-participant-page'), 'RootAdminMapFindingParticipantPage'),
                  },
                  {
                    // The old Unmapped participants list and its map links became findings (#1999).
                    path: 'providers/unmapped-participants/*',
                    element: <Navigate replace to={SYNC_FINDINGS_PATH} />,
                  },
                  {
                    path: 'pricing',
                    lazy: page(() => import('@/features/root-admin/root-admin-pricing-page'), 'RootAdminPricingPage'),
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
