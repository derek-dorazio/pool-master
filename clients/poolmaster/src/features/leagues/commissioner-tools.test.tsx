import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type InitialEntry, Outlet } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { PlanFeature, LeagueStatus } from '@poolmaster/contract';
import { bindApiMocks } from '@/test/msw-api';
import { AuthProvider } from '@/features/auth/auth-provider';
import { Toaster } from '@/features/shared/ui';
import { getLeagueByCodeQueryKey, listCustomerLeaguesQueryKey, listLeaguesQueryKey, type LeaguePlanUsageResponse, type PlanChangeDto } from '@/lib/api';
import { setupGuideReads } from './use-league-setup-guide';
import { championshipReads } from '@/features/championships/use-championship-query';
import { cupReads } from '@/features/championships/use-cups-query';
import { CommissionerRouteGuard, MemberRouteGuard } from '@/routes/route-guards';
import { EditChampionshipSettingsPage } from '@/features/championships/edit-championship-settings-page';
import { OPENED_FROM_SETUP_GUIDE_STATE } from './league-routing';
import { LeaguePlanEditRedirect, LeaguePlanPage } from '@/features/plans/league-plan-page';
import { buildPlanEntitlements, buildPlanListResponse } from '@/features/plans/test/fixtures';
import { sportLeagueFixture } from '@/features/root-admin/sport-test-fixtures';
import { buildChampionshipProfiles, buildCustomPointsProfile } from '@/features/championships/test/fixtures';
import { LegacyEditLeagueRedirect } from '@/routes/legacy-redirects';
import { ShellNavigation } from '@/features/app-shell/navigation/shell-navigation';
import { EditEventEmailsPage } from './edit-event-emails-page';
import { LeagueSettingsPage } from './league-settings-page';
import {
  activateLeagueData,
  apiSuccess,
  buildCurrentUser,
  buildLeague,
  buildLeagueMembership,
  buildLeagueSquad,
  buildLeagueSquadMember,
  buildMemberUser,
  deleteLeagueData,
  getLeagueByCodeData,
  inactivateLeagueData,
  listLeaguesData,
  listLeagueSquadsData,
  updateLeagueDetailsData,
} from './test/fixtures';

const activateLeagueMock = vi.fn();
const deleteLeagueMock = vi.fn();
const listLeaguesMock = vi.fn();
const extendLeaguePlanRenewalMock = vi.fn();
const getCurrentUserMock = vi.fn();
const getLeagueByCodeMock = vi.fn();
const getLeaguePlanUsageMock = vi.fn();
const inactivateLeagueMock = vi.fn();
const listLeagueMembersMock = vi.fn();
const listLeaguePaymentsMock = vi.fn();
const listLeaguePlansMock = vi.fn();
const listLeagueSquadsMock = vi.fn();
const listSportLeaguesMock = vi.fn();
const refreshTokenMock = vi.fn();
const updateLeagueChampionshipSettingsMock = vi.fn();
const getCurrentChampionshipYearMock = vi.fn();
const listChampionshipProfilesMock = vi.fn();
const updateLeagueDetailsMock = vi.fn();
const updateLeagueEventEmailSettingsMock = vi.fn();
const updateLeaguePlanMock = vi.fn();
const getLeagueSetupGuideMock = vi.fn();
const confirmLeagueSetupSettingsMock = vi.fn();
const getLeagueFavoriteSportLeaguesMock = vi.fn();

bindApiMocks({
  activateLeague: activateLeagueMock,
  deleteLeague: deleteLeagueMock,
  extendLeaguePlanRenewal: extendLeaguePlanRenewalMock,
  getUser: getCurrentUserMock,
  getLeagueByCode: getLeagueByCodeMock,
  getLeagueFavoriteSportLeagues: getLeagueFavoriteSportLeaguesMock,
  getLeaguePlanUsage: getLeaguePlanUsageMock,
  inactivateLeague: inactivateLeagueMock,
  listLeagueMembers: listLeagueMembersMock,
  listLeaguePayments: listLeaguePaymentsMock,
  listLeaguePlans: listLeaguePlansMock,
  listLeagueSquads: listLeagueSquadsMock,
  listLeagues: listLeaguesMock,
  listSportLeagues: listSportLeaguesMock,
  refreshToken: refreshTokenMock,
  updateLeagueChampionshipSettings: updateLeagueChampionshipSettingsMock,
  getCurrentChampionshipYear: getCurrentChampionshipYearMock,
  listChampionshipProfiles: listChampionshipProfilesMock,
  updateLeagueDetails: updateLeagueDetailsMock,
  updateLeagueEventEmailSettings: updateLeagueEventEmailSettingsMock,
  updateLeaguePlan: updateLeaguePlanMock,
  getLeagueSetupGuide: getLeagueSetupGuideMock,
  confirmLeagueSetupSettings: confirmLeagueSetupSettingsMock,
});

/** The browser's Back button and address bar, which a MemoryRouter has none of. */
function HistoryProbe() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <>
      <button data-testid="history-back" onClick={() => void navigate(-1)} type="button" />
      <span data-testid="history-location">{`${location.pathname}${location.search}`}</span>
    </>
  );
}

function renderCommissionerTools(path: InitialEntry | InitialEntry[] = '/league/BIGDAWGS/admin') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const entries = Array.isArray(path) ? path : [path];
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
          <HistoryProbe />
          <Routes>
            <Route element={<MemberRouteGuard />}>
              <Route element={<CommissionerRouteGuard />} path="/league/:leagueCode/admin">
                <Route element={<><ShellNavigation /><Outlet /></>}>
                  <Route element={<LeagueSettingsPage />} index />
                  <Route element={<LegacyEditLeagueRedirect />} path="edit" />
                  <Route element={<EditChampionshipSettingsPage />} path="championships/edit" />
                  <Route element={<EditEventEmailsPage />} path="event-emails/edit" />
                  <Route element={<LeaguePlanPage />} path="plan" />
                  <Route element={<LeaguePlanEditRedirect />} path="plan/edit" />
                  <Route element={<div data-testid="contest-types-destination" />} path="contest-types" />
                </Route>
              </Route>
            </Route>
            <Route element={<div data-testid="league-home-destination" />} path="/league/:leagueCode" />
            <Route element={<div data-testid="manage-leagues-page" />} path="/manage/customers/leagues" />
            <Route element={<div data-testid="welcome-page" />} path="/welcome" />
          </Routes>
          <Toaster />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}

// Golf lists before basketball, the platform's order; the Champions Tour is no longer active.
const PGA = sportLeagueFixture({ id: 'sl-pga', name: 'PGA Tour' });
const LPGA = sportLeagueFixture({ id: 'sl-lpga', name: 'LPGA Tour' });
const CHAMPIONS = sportLeagueFixture({ id: 'sl-champions', name: 'Champions Tour', isActive: false });
const NBA = sportLeagueFixture({ id: 'sl-nba', name: 'NBA', sport: 'BASKETBALL', sportId: 'sport-basketball' });
const WNBA = sportLeagueFixture({ id: 'sl-wnba', name: 'WNBA', sport: 'BASKETBALL', sportId: 'sport-basketball' });
// In the platform's sport league order, as the API lists them: by sport, then each league's place.
const SPORT_LEAGUES = [NBA, WNBA, PGA, LPGA, CHAMPIONS];

function primeMocks({
  isActive = true,
  isRootAdmin = false,
  leagueRole = 'COMMISSIONER',
  league = {},
  favorites = [],
  profiles = buildChampionshipProfiles(),
}: {
  isActive?: boolean;
  isRootAdmin?: boolean;
  leagueRole?: 'COMMISSIONER' | 'MEMBER';
  league?: Parameters<typeof buildLeague>[0];
  favorites?: { favoriteSportLeagueIds: string[] } | [];
  profiles?: ReturnType<typeof buildChampionshipProfiles>;
} = {}) {
  getLeagueFavoriteSportLeaguesMock.mockResolvedValue(apiSuccess(Array.isArray(favorites) ? { favoriteSportLeagueIds: [] } : favorites));
  getCurrentChampionshipYearMock.mockResolvedValue(apiSuccess({ currentYear: 2026 }));
  listChampionshipProfilesMock.mockResolvedValue(apiSuccess(profiles));
  getCurrentUserMock.mockResolvedValue(apiSuccess({ user: buildCurrentUser({ isRootAdmin }) }));
  refreshTokenMock.mockResolvedValue({ data: null });
  getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(
    buildLeague({ status: isActive ? LeagueStatus.ACTIVE : LeagueStatus.INACTIVE, ...league }),
    { membership: buildLeagueMembership({ role: leagueRole }), managesLeague: isRootAdmin || leagueRole === 'COMMISSIONER' },
  )));
  listLeaguesMock.mockResolvedValue(apiSuccess(listLeaguesData([])));
  listSportLeaguesMock.mockResolvedValue(apiSuccess({ sportLeagues: SPORT_LEAGUES }));
  getLeagueSetupGuideMock.mockResolvedValue(apiSuccess({ guide: { isShown: false, steps: [] } }));
  listLeaguePaymentsMock.mockResolvedValue(apiSuccess({ payments: [] }));
  listLeagueMembersMock.mockResolvedValue(apiSuccess({
    members: [
      buildLeagueMembership({ id: 'm-1', userId: 'user-1', role: 'COMMISSIONER' }),
      buildLeagueMembership({
        id: 'm-2',
        userId: 'user-2',
        role: 'MEMBER',
        user: buildMemberUser({ id: 'user-2', name: 'Morgan Member' }),
      }),
    ],
  }));
  listLeagueSquadsMock.mockResolvedValue(apiSuccess(listLeagueSquadsData([
    buildLeagueSquad({ members: [buildLeagueSquadMember()] }),
    buildLeagueSquad({
      id: 'team-2',
      name: 'Second Team',
      members: [buildLeagueSquadMember({
        id: 'team-membership-2',
        squadId: 'team-2',
        userId: 'user-2',
        user: buildMemberUser({ id: 'user-2', name: 'Morgan Member' }),
      })],
    }),
  ])));
}

afterEach(() => {
  for (const mock of [
    activateLeagueMock, deleteLeagueMock, extendLeaguePlanRenewalMock, getCurrentUserMock, getLeagueByCodeMock, getLeagueFavoriteSportLeaguesMock,
    getLeaguePlanUsageMock, inactivateLeagueMock, listLeagueMembersMock, listLeaguePaymentsMock, listLeaguePlansMock,
    listLeagueSquadsMock, listLeaguesMock, listSportLeaguesMock,
    refreshTokenMock, updateLeagueChampionshipSettingsMock, getCurrentChampionshipYearMock, listChampionshipProfilesMock, updateLeagueDetailsMock, updateLeagueEventEmailSettingsMock,
    updateLeaguePlanMock, getLeagueSetupGuideMock, confirmLeagueSetupSettingsMock,
  ]) {
    mock.mockReset();
  }
});

describe('Commissioner tools guard', () => {
  it('sends a member who opens Commissioner tools to League Home', async () => {
    primeMocks({ leagueRole: 'MEMBER' });

    renderCommissionerTools();

    expect(await screen.findByTestId('league-home-destination')).toBeInTheDocument();
    expect(screen.queryByTestId('league-settings-page')).not.toBeInTheDocument();
  });

  it('lets a commissioner into League settings', async () => {
    primeMocks();

    renderCommissionerTools();

    expect(await screen.findByTestId('league-settings-page')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'League' })).toHaveAttribute('href', '/league/BIGDAWGS');
  });

  it('opens League settings with one page heading and a fact line of its plan, members and start date', async () => {
    primeMocks();

    renderCommissionerTools();

    expect(await screen.findByRole('heading', { level: 1, name: 'League settings' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    const meta = screen.getByTestId('league-settings-header-meta');
    expect(meta).toHaveTextContent(/plan/);
    expect(await within(meta).findByText('2 members')).toBeInTheDocument();
    expect(meta).toHaveTextContent(/^.*Created /);
  });

  it('opens Contest types inside Commissioner tools with Contests lit, since it sits beside Create contest', async () => {
    primeMocks();

    renderCommissionerTools('/league/BIGDAWGS/admin/contest-types');

    expect(await screen.findByTestId('contest-types-destination')).toBeInTheDocument();
    expect(screen.getByTestId('commissioner-tools-menu-contests')).toHaveAttribute('aria-current', 'page');
  });

  it('lets a root admin who is not a commissioner into League settings', async () => {
    primeMocks({ isRootAdmin: true, leagueRole: 'MEMBER' });

    renderCommissionerTools();

    expect(await screen.findByTestId('league-settings-page')).toBeInTheDocument();
  });

  it('shows the league load error with a way back when the league cannot be loaded', async () => {
    primeMocks();
    getLeagueByCodeMock.mockResolvedValue({
      error: { error: { code: 'LEAGUE_NOT_FOUND', message: 'Not found' } },
      response: { status: 404 },
    });

    renderCommissionerTools();

    expect(await screen.findByRole('link', { name: 'Back to welcome' })).toHaveAttribute('href', '/welcome');
  });
});

describe('League settings', () => {
  it('shows the league properties and its commissioners by name', async () => {
    primeMocks();

    renderCommissionerTools();

    const general = within(await screen.findByTestId('league-settings-general'));
    expect(general.getByText('Big Dawgs')).toBeInTheDocument();
    expect(general.getByText('A test league')).toBeInTheDocument();
    expect(general.getByText(`${window.location.host}/league/bigdawgs`)).toBeInTheDocument();
    expect(await general.findByText('Casey Commissioner')).toBeInTheDocument();
    expect(general.queryByText('Morgan Member')).not.toBeInTheDocument();
    expect(general.getByRole('link', { name: 'Edit' })).toHaveAttribute('href', '/league/BIGDAWGS/admin?edit=general');
  });

  it('names every active commissioner from the league memberships in the order the API lists them, team or no team, without reading the league\'s teams', async () => {
    primeMocks();
    listLeagueMembersMock.mockResolvedValue(apiSuccess({
      members: [
        buildLeagueMembership({ id: 'm-1', userId: 'user-1', role: 'COMMISSIONER' }),
        buildLeagueMembership({
          id: 'm-3',
          userId: 'user-3',
          role: 'COMMISSIONER',
          user: buildMemberUser({ id: 'user-3', name: 'Avery Teamless' }),
        }),
      ],
    }));

    renderCommissionerTools();

    const commissioners = await screen.findByTestId('league-settings-commissioners');
    await waitFor(() => expect(commissioners).toHaveTextContent('Casey Commissioner, Avery Teamless'));
    expect(listLeagueSquadsMock).not.toHaveBeenCalled();
  });

  it('shows the league web address as a live link that opens in a new tab, with Copy', async () => {
    primeMocks();
    renderCommissionerTools();

    const row = within(await screen.findByTestId('league-settings-web-address'));
    expect(row.getByText('League web address')).toBeInTheDocument();
    const link = row.getByRole('link', { name: /\/league\/bigdawgs$/ });
    expect(link).toHaveAttribute('href', `${window.location.origin}/league/bigdawgs`);
    expect(link).toHaveAttribute('target', '_blank');
    expect(row.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
  });

  it('inactivates the league only after the commissioner confirms', async () => {
    primeMocks();
    inactivateLeagueMock.mockResolvedValue(apiSuccess(inactivateLeagueData(buildLeague({ status: LeagueStatus.INACTIVE }))));
    const { queryClient } = renderCommissionerTools();

    fireEvent.click(await screen.findByRole('button', { name: 'Inactivate league' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Inactivate league' }));
    expect(inactivateLeagueMock).not.toHaveBeenCalled();
    getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(buildLeague({ status: LeagueStatus.INACTIVE }))));
    fireEvent.click(dialog.getByRole('button', { name: 'Inactivate' }));

    expect(await screen.findByRole('button', { name: 'Activate league' })).toBeInTheDocument();
    expect(screen.getByTestId('league-inactive-banner')).toBeInTheDocument();
    expect(queryClient.getQueryData(getLeagueByCodeQueryKey({ path: { leagueCode: 'BIGDAWGS' } }))).toMatchObject({ league: { status: LeagueStatus.INACTIVE } });
  });

  it('shows the reason inside the confirmation when inactivating fails, leaving the league active', async () => {
    primeMocks();
    inactivateLeagueMock.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', message: 'Inactivation unavailable' } },
    });

    renderCommissionerTools();

    fireEvent.click(await screen.findByRole('button', { name: 'Inactivate league' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Inactivate league' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Inactivate' }));

    expect(await dialog.findByRole('alert')).toHaveTextContent('Something went wrong. Please try again.');
    expect(screen.queryByTestId('league-inactive-banner')).not.toBeInTheDocument();
  });

  it('keeps Delete league unavailable while the league is active', async () => {
    primeMocks();

    renderCommissionerTools();

    expect(await screen.findByRole('button', { name: 'Delete league' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('makes an inactive league read-only: Edit is unavailable and Activate replaces Inactivate', async () => {
    primeMocks({ isActive: false });

    renderCommissionerTools();

    expect(await screen.findByTestId('league-inactive-banner')).toBeInTheDocument();
    expect(screen.getByTestId('league-settings-edit')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('league-settings-championships-edit')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('button', { name: 'Inactivate league' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Activate league' })).toBeEnabled();
  });

  it('activates an inactive league straight away', async () => {
    primeMocks({ isActive: false });
    activateLeagueMock.mockResolvedValue(apiSuccess(activateLeagueData(buildLeague({ status: LeagueStatus.ACTIVE }))));

    renderCommissionerTools();

    await screen.findByRole('button', { name: 'Activate league' });
    getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(buildLeague({ status: LeagueStatus.ACTIVE }))));
    fireEvent.click(screen.getByRole('button', { name: 'Activate league' }));

    expect(await screen.findByRole('button', { name: 'Inactivate league' })).toBeInTheDocument();
    expect(screen.queryByTestId('league-inactive-banner')).not.toBeInTheDocument();
  });

  it('shows the reason when activating fails, leaving the league inactive', async () => {
    primeMocks({ isActive: false });
    activateLeagueMock.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', message: 'Activation unavailable' } },
    });

    renderCommissionerTools();

    fireEvent.click(await screen.findByRole('button', { name: 'Activate league' }));

    expect(await screen.findByText('Something went wrong. Please try again.')).toBeInTheDocument();
    expect(screen.getByTestId('league-inactive-banner')).toBeInTheDocument();
  });

  it('enables delete only once the typed code matches the league code, ignoring case and surrounding spaces', async () => {
    primeMocks({ isActive: false });
    deleteLeagueMock.mockResolvedValue(apiSuccess(deleteLeagueData()));

    renderCommissionerTools();

    fireEvent.click(await screen.findByRole('button', { name: 'Delete league' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Delete league' }));
    const confirm = dialog.getByRole('button', { name: 'Delete league' });
    expect(confirm).toBeDisabled();

    fireEvent.change(dialog.getByLabelText('Type BIGDAWGS'), { target: { value: 'BIGDOGS' } });
    expect(confirm).toBeDisabled();
    fireEvent.change(dialog.getByLabelText('Type BIGDAWGS'), { target: { value: '  bigdawgs ' } });
    expect(confirm).toBeEnabled();

    fireEvent.click(confirm);

    expect(await screen.findByTestId('welcome-page')).toBeInTheDocument();
    expect(deleteLeagueMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1' },
      body: { leagueCode: 'BIGDAWGS' },
    }));
  });

  it('returns a root admin to Manage Leagues after deleting an inactive league', async () => {
    primeMocks({ isActive: false, isRootAdmin: true, leagueRole: 'MEMBER' });
    deleteLeagueMock.mockResolvedValue(apiSuccess(deleteLeagueData()));

    renderCommissionerTools();

    fireEvent.click(await screen.findByRole('button', { name: 'Delete league' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Delete league' }));
    fireEvent.change(dialog.getByLabelText('Type BIGDAWGS'), { target: { value: 'BIGDAWGS' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Delete league' }));

    expect(await screen.findByTestId('manage-leagues-page')).toBeInTheDocument();
  });

  it('shows the reason and keeps the league when deleting fails', async () => {
    primeMocks({ isActive: false });
    deleteLeagueMock.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', message: 'Delete unavailable' } },
    });

    renderCommissionerTools();

    fireEvent.click(await screen.findByRole('button', { name: 'Delete league' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Delete league' }));
    fireEvent.change(dialog.getByLabelText('Type BIGDAWGS'), { target: { value: 'BIGDAWGS' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Delete league' }));

    expect(await dialog.findByText('Something went wrong. Please try again.')).toBeInTheDocument();
    expect(screen.getByTestId('league-settings-page')).toBeInTheDocument();
  });
});

describe('League settings in the setup guide (issue 2705)', () => {
  const guide = (settingsDone: boolean) => ({
    isShown: true,
    steps: [
      { step: 'INVITE_MEMBERS' as const, isDone: false, doneBy: null, count: null },
      settingsDone
        ? { step: 'REVIEW_SETTINGS' as const, isDone: true, doneBy: 'SETTINGS_CONFIRMED' as const, count: null }
        : { step: 'REVIEW_SETTINGS' as const, isDone: false, doneBy: null, count: null },
      { step: 'CREATE_CONTEST' as const, isDone: false, doneBy: null, count: null },
    ],
  });

  it('asks the commissioner to look the settings over while the guide\'s settings step is open, and Looks good marks it done through the API', async () => {
    primeMocks();
    getLeagueSetupGuideMock.mockResolvedValue(apiSuccess({ guide: guide(false) }));
    confirmLeagueSetupSettingsMock.mockResolvedValue(apiSuccess({ guide: guide(true) }));

    renderCommissionerTools();

    expect(await screen.findByTestId('league-settings-setup-step')).toHaveTextContent('Setup guide: review your settings');
    getLeagueSetupGuideMock.mockResolvedValue(apiSuccess({ guide: guide(true) }));
    fireEvent.click(screen.getByTestId('league-settings-looks-good'));

    await waitFor(() => expect(screen.queryByTestId('league-settings-setup-step')).not.toBeInTheDocument());
    expect(screen.getByTestId('app-toast')).toHaveTextContent('Settings step marked done');
    expect(confirmLeagueSetupSettingsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
  });

  it('shows no settings step once it is done, or when the guide no longer shows', async () => {
    primeMocks();
    getLeagueSetupGuideMock.mockResolvedValue(apiSuccess({ guide: guide(true) }));
    const { unmount } = renderCommissionerTools();
    expect(await screen.findByTestId('league-settings-general')).toBeInTheDocument();
    expect(screen.queryByTestId('league-settings-setup-step')).not.toBeInTheDocument();
    unmount();

    getLeagueSetupGuideMock.mockResolvedValue(apiSuccess({ guide: { ...guide(false), isShown: false } }));
    renderCommissionerTools();
    expect(await screen.findByTestId('league-settings-general')).toBeInTheDocument();
    expect(screen.queryByTestId('league-settings-setup-step')).not.toBeInTheDocument();
  });

  it('never reads the guide for a root admin looking in, who is not one of the league\'s commissioners', async () => {
    primeMocks({ isRootAdmin: true, leagueRole: 'MEMBER' });
    renderCommissionerTools();
    expect(await screen.findByTestId('league-settings-general')).toBeInTheDocument();
    expect(getLeagueSetupGuideMock).not.toHaveBeenCalled();
  });

  it('never reads or shows the guide for a root admin whose commissioner membership has ended', async () => {
    primeMocks({ isRootAdmin: true });
    getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(
      buildLeague(),
      { membership: buildLeagueMembership({ role: 'COMMISSIONER', status: 'INACTIVE' }), managesLeague: true },
    )));
    renderCommissionerTools();
    expect(await screen.findByTestId('league-settings-general')).toBeInTheDocument();
    expect(getLeagueSetupGuideMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('league-settings-setup-step')).not.toBeInTheDocument();
  });
});

describe('Edit league dialog', () => {
  it('saves name, description and icon in one request, closes the dialog and shows them on League settings', async () => {
    primeMocks();
    updateLeagueDetailsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague({
      name: 'Bigger Dawgs',
      description: 'Updated description',
      iconKey: 'GOLF_FLAG',
    }))));
    const { queryClient } = renderCommissionerTools('/league/BIGDAWGS/admin?edit=general');
    queryClient.setQueryData(listLeaguesQueryKey(), listLeaguesData([buildLeague()]));

    fireEvent.change(await screen.findByLabelText('League name'), { target: { value: 'Bigger Dawgs' } });
    fireEvent.change(screen.getByLabelText(/Description/), { target: { value: 'Updated description' } });
    fireEvent.click(screen.getByRole('button', { name: /Golf flag/ }));
    // League settings reads the league again on arrival, as the server now has it.
    getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(buildLeague({
      name: 'Bigger Dawgs',
      description: 'Updated description',
      iconKey: 'GOLF_FLAG',
    }))));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByTestId('edit-league-dialog')).not.toBeInTheDocument());
    const general = within(screen.getByTestId('league-settings-general'));
    expect(await general.findByText('Bigger Dawgs')).toBeInTheDocument();
    expect(updateLeagueDetailsMock).toHaveBeenCalledTimes(1);
    expect(updateLeagueDetailsMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1' },
      body: { name: 'Bigger Dawgs', description: 'Updated description', iconKey: 'GOLF_FLAG' },
    }));
    // The league selector reads the leagues list, which the save marks to be read again.
    expect(queryClient.getQueryState(listLeaguesQueryKey())?.isInvalidated).toBe(true);
  });

  it('opens with an empty description for a league that has none, and saves the name without sending a description', async () => {
    primeMocks();
    getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(buildLeague({ description: null }))));
    updateLeagueDetailsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague({ name: 'Bigger Dawgs', description: null }))));

    renderCommissionerTools('/league/BIGDAWGS/admin?edit=general');

    fireEvent.change(await screen.findByLabelText('League name'), { target: { value: 'Bigger Dawgs' } });
    expect(screen.getByLabelText(/Description/)).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(updateLeagueDetailsMock).toHaveBeenCalledTimes(1));
    expect(updateLeagueDetailsMock).toHaveBeenCalledWith(expect.objectContaining({
      body: { name: 'Bigger Dawgs', iconKey: buildLeague().iconKey },
    }));
  });

  it('confirms a save with a League saved toast that stays after the dialog closes', async () => {
    primeMocks();
    updateLeagueDetailsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague({ name: 'Bigger Dawgs' }))));

    renderCommissionerTools('/league/BIGDAWGS/admin?edit=general');

    fireEvent.change(await screen.findByLabelText('League name'), { target: { value: 'Bigger Dawgs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByTestId('edit-league-dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('League saved')).toBeInTheDocument();
  });

  it('steps Back over the entry the Edit link pushed when the dialog closes, so one Back then leaves League settings', async () => {
    primeMocks();

    renderCommissionerTools(['/league/BIGDAWGS', '/league/BIGDAWGS/admin']);

    fireEvent.click(await screen.findByTestId('league-settings-edit'));
    expect(await screen.findByRole('dialog', { name: 'Edit league' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByTestId('edit-league-dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('history-location')).toHaveTextContent(/^\/league\/BIGDAWGS\/admin$/);
    fireEvent.click(screen.getByTestId('history-back'));
    expect(await screen.findByTestId('league-home-destination')).toBeInTheDocument();
  });

  it('drops the edit query in place when the dialog was opened by a link, leaving the page before it one Back away', async () => {
    primeMocks();

    renderCommissionerTools(['/league/BIGDAWGS', '/league/BIGDAWGS/admin?edit=general']);

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByTestId('edit-league-dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('history-location')).toHaveTextContent(/^\/league\/BIGDAWGS\/admin$/);
    fireEvent.click(screen.getByTestId('history-back'));
    expect(await screen.findByTestId('league-home-destination')).toBeInTheDocument();
  });

  it('asks before discarding on Escape when something was changed, and Discard closes without saving', async () => {
    primeMocks();
    renderCommissionerTools('/league/BIGDAWGS/admin');
    fireEvent.click(await screen.findByTestId('league-settings-edit'));
    fireEvent.change(await screen.findByLabelText('League name'), { target: { value: 'Never saved' } });

    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Edit league' }), { key: 'Escape' });

    expect(await screen.findByRole('dialog', { name: 'Discard your changes?' })).toBeInTheDocument();
    expect(screen.getByTestId('edit-league-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));

    await waitFor(() => expect(screen.queryByTestId('edit-league-dialog')).not.toBeInTheDocument());
    expect(updateLeagueDetailsMock).not.toHaveBeenCalled();
  });

  it('keeps what was typed when the commissioner chooses Keep editing', async () => {
    primeMocks();
    renderCommissionerTools('/league/BIGDAWGS/admin?edit=general');
    fireEvent.change(await screen.findByLabelText('League name'), { target: { value: 'Still typing' } });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard your changes?' })).not.toBeInTheDocument());
    expect(screen.getByLabelText('League name')).toHaveValue('Still typing');
  });

  it('closes on Escape at once when nothing was changed', async () => {
    primeMocks();
    renderCommissionerTools('/league/BIGDAWGS/admin?edit=general');

    fireEvent.keyDown(await screen.findByRole('dialog', { name: 'Edit league' }), { key: 'Escape' });

    await waitFor(() => expect(screen.queryByTestId('edit-league-dialog')).not.toBeInTheDocument());
  });

  it('keeps Save off until the commissioner changes something', async () => {
    primeMocks();
    renderCommissionerTools('/league/BIGDAWGS/admin?edit=general');

    const save = await screen.findByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Golf flag/ }));

    await waitFor(() => expect(save).toBeEnabled());
    expect(updateLeagueDetailsMock).not.toHaveBeenCalled();
  });

  it('opens clean after a failed save is cancelled, without the old failure reason', async () => {
    primeMocks();
    updateLeagueDetailsMock.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', message: 'Save unavailable' } },
    });

    renderCommissionerTools('/league/BIGDAWGS/admin');

    fireEvent.click(await screen.findByTestId('league-settings-edit'));
    fireEvent.change(await screen.findByLabelText('League name'), { target: { value: 'Bigger Dawgs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Please try again.');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByTestId('edit-league-dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId('league-settings-edit'));

    expect(await screen.findByRole('dialog', { name: 'Edit league' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('clears a failed save\'s reason as soon as the commissioner types again', async () => {
    primeMocks();
    updateLeagueDetailsMock.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', message: 'Save unavailable' } },
    });

    renderCommissionerTools('/league/BIGDAWGS/admin?edit=general');

    fireEvent.change(await screen.findByLabelText('League name'), { target: { value: 'Bigger Dawgs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Please try again.');
    fireEvent.change(screen.getByLabelText('League name'), { target: { value: 'Biggest Dawgs' } });

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('sends the current icon unchanged when only the name changes', async () => {
    primeMocks();
    updateLeagueDetailsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague({ name: 'Bigger Dawgs' }))));

    renderCommissionerTools('/league/BIGDAWGS/admin?edit=general');

    fireEvent.change(await screen.findByLabelText('League name'), { target: { value: 'Bigger Dawgs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByTestId('edit-league-dialog')).not.toBeInTheDocument());
    expect(updateLeagueDetailsMock).toHaveBeenCalledWith(expect.objectContaining({
      body: { name: 'Bigger Dawgs', description: 'A test league', iconKey: 'TROPHY' },
    }));
  });

  it('sends no description when it is emptied, which the contract treats as clearing it', async () => {
    primeMocks();
    updateLeagueDetailsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague({ description: null }))));

    renderCommissionerTools('/league/BIGDAWGS/admin?edit=general');

    fireEvent.change(await screen.findByLabelText(/Description/), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(updateLeagueDetailsMock).toHaveBeenCalledWith(expect.objectContaining({
      body: { name: 'Big Dawgs', iconKey: 'TROPHY' },
    })));
  });

  it('blocks saving a blank name and says why next to the field', async () => {
    primeMocks();

    renderCommissionerTools('/league/BIGDAWGS/admin?edit=general');

    fireEvent.change(await screen.findByLabelText('League name'), { target: { value: '  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('League name is required.')).toBeInTheDocument();
    expect(updateLeagueDetailsMock).not.toHaveBeenCalled();
  });

  it('keeps the dialog open with the reason when saving fails', async () => {
    primeMocks();
    updateLeagueDetailsMock.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', message: 'Save unavailable' } },
    });

    renderCommissionerTools('/league/BIGDAWGS/admin?edit=general');

    fireEvent.change(await screen.findByLabelText('League name'), { target: { value: 'Bigger Dawgs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Please try again.');
    expect(screen.getByLabelText('League name')).toHaveValue('Bigger Dawgs');
  });

  it('keeps what the commissioner typed when the league is read again in the background', async () => {
    primeMocks();
    const { queryClient } = renderCommissionerTools('/league/BIGDAWGS/admin?edit=general');

    fireEvent.change(await screen.findByLabelText('League name'), { target: { value: 'Unsaved name' } });
    getLeagueByCodeMock.mockResolvedValueOnce(apiSuccess(getLeagueByCodeData(buildLeague({ name: 'Server name' }))));

    await act(async () => {
      await queryClient.refetchQueries({ queryKey: getLeagueByCodeQueryKey({ path: { leagueCode: 'BIGDAWGS' } }) });
    });

    await waitFor(() => expect(queryClient.getQueryData(getLeagueByCodeQueryKey({ path: { leagueCode: 'BIGDAWGS' } }))).toMatchObject({
      league: { name: 'Server name' },
    }));
    expect(screen.getByLabelText('League name')).toHaveValue('Unsaved name');
  });

  it('opens the dialog on League settings from an old Edit league link', async () => {
    primeMocks();

    renderCommissionerTools('/league/BIGDAWGS/admin/edit');

    expect(await screen.findByRole('dialog', { name: 'Edit league' })).toBeInTheDocument();
    expect(screen.getByTestId('league-settings-page')).toBeInTheDocument();
    expect(screen.getByLabelText('League name')).toHaveValue('Big Dawgs');
  });

  it('never opens Edit league on an inactive league, which stays read-only', async () => {
    primeMocks({ isActive: false });

    renderCommissionerTools('/league/BIGDAWGS/admin?edit=general');

    expect(await screen.findByTestId('league-settings-page')).toBeInTheDocument();
    expect(screen.getByTestId('league-inactive-banner')).toBeInTheDocument();
    expect(screen.queryByTestId('edit-league-dialog')).not.toBeInTheDocument();
  });

  it('Cancel closes the dialog without saving', async () => {
    primeMocks();

    renderCommissionerTools('/league/BIGDAWGS/admin?edit=general');

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByTestId('edit-league-dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('league-settings-page')).toBeInTheDocument();
    expect(updateLeagueDetailsMock).not.toHaveBeenCalled();
  });
});

describe('Championship settings', () => {
  it.each([
    ['a plan with every championship feature', undefined],
    ['a plan with none', ['EMAIL_CONTEST_OPENED' as const]],
  ])('shows one Championships row on League settings on %s, opening Championship settings, and reads nothing about championships', async (_plan, features) => {
    primeMocks(features ? { league: { planEntitlements: buildPlanEntitlements({ features }) } } : undefined);
    primeLockedPlanList();

    renderCommissionerTools();

    const championships = within(await screen.findByTestId('league-settings-championships'));
    expect(championships.getAllByRole('listitem')).toHaveLength(1);
    expect(championships.getByRole('link', { name: 'Edit' })).toHaveAttribute('href', '/league/BIGDAWGS/admin/championships/edit');
    await screen.findByTestId('league-settings-commissioners');
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(listChampionshipProfilesMock).not.toHaveBeenCalled();
    expect(getCurrentChampionshipYearMock).not.toHaveBeenCalled();
  });

  it('saves a renamed championship on custom points in one request, previewing what each place earns, and returns to League settings', async () => {
    primeMocks();
    updateLeagueChampionshipSettingsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague({ cupName: 'Dawg Bowl', platformPointsProfileId: 'custom-profile-1' }))));
    const { queryClient } = renderCommissionerTools('/league/BIGDAWGS/admin/championships/edit');
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    fireEvent.change(await screen.findByLabelText('Championship name'), { target: { value: 'Dawg Bowl' } });
    fireEvent.click(screen.getByTestId('edit-championships-points-custom'));
    fireEvent.change(screen.getByLabelText('Custom points'), { target: { value: '10, 6 3' } });

    expect(screen.getByTestId('championship-points-preview-1st')).toHaveTextContent('10');
    expect(screen.getByTestId('championship-points-preview-3rd')).toHaveTextContent('3');
    expect(screen.queryByTestId('championship-points-preview-4th')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await waitFor(() => expect(updateLeagueChampionshipSettingsMock).toHaveBeenCalledTimes(1));
    expect(updateLeagueChampionshipSettingsMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1' },
      body: {
        championshipSwitch: 'ON',
        cupsSwitch: 'ON',
        cupName: 'Dawg Bowl',
        platformPointsProfileId: null,
        customPoints: [{ place: 1, points: 10 }, { place: 2, points: 6 }, { place: 3, points: 3 }],
        platformChampionshipProfileId: 'b0000000-0000-4000-8000-000000000001',
        hallOfLameVisible: true,
      },
    }));
    expect(await screen.findByTestId('league-settings-page')).toBeInTheDocument();
    // Open cups and the open year score on the profiles as they stand, so they are read again.
    for (const queryKey of [...cupReads('league-1'), ...championshipReads('league-1'), ...setupGuideReads('league-1')]) {
      expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey }));
    }
  });

  it('returns to League Home, where the setup guide is, on save and on cancel when the guide opened the page', async () => {
    primeMocks();
    updateLeagueChampionshipSettingsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague({ cupName: 'Dawg Bowl' }))));
    const fromGuide = { pathname: '/league/BIGDAWGS/admin/championships/edit', state: OPENED_FROM_SETUP_GUIDE_STATE };
    const view = renderCommissionerTools(fromGuide);

    fireEvent.change(await screen.findByLabelText('Championship name'), { target: { value: 'Dawg Bowl' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByTestId('league-home-destination')).toBeInTheDocument();
    view.unmount();

    renderCommissionerTools(fromGuide);
    fireEvent.click(await screen.findByRole('link', { name: 'Cancel' }));
    expect(await screen.findByTestId('league-home-destination')).toBeInTheDocument();
  });

  it('starts on the league\'s own custom points, sends none when switched to Top ten, and previews the profile\'s points the API sent', async () => {
    const own = buildCustomPointsProfile([5, 2]);
    const profiles = buildChampionshipProfiles();
    primeMocks({ league: { platformPointsProfileId: own.id }, profiles: { ...profiles, pointsProfiles: [...profiles.pointsProfiles, own] } });
    updateLeagueChampionshipSettingsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague({ platformPointsProfileId: 'a0000000-0000-4000-8000-000000000002' }))));

    renderCommissionerTools('/league/BIGDAWGS/admin/championships/edit');

    expect(await screen.findByLabelText('Custom points')).toHaveValue('5, 2');
    fireEvent.click(screen.getByTestId('edit-championships-points-TOP_TEN'));
    expect(screen.queryByLabelText('Custom points')).not.toBeInTheDocument();
    expect(screen.getByTestId('championship-points-preview-1st')).toHaveTextContent('25');
    expect(screen.getByTestId('championship-points-preview-10th')).toHaveTextContent('1');
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await waitFor(() => expect(updateLeagueChampionshipSettingsMock).toHaveBeenCalled());
    expect(updateLeagueChampionshipSettingsMock.mock.lastCall?.[0]).toMatchObject({ body: { platformPointsProfileId: 'a0000000-0000-4000-8000-000000000002', customPoints: null } });
  });

  it('says how many of the year\'s final contests each counting choice counts, warns when Cup contests counts none, and saves the choice', async () => {
    const profiles = buildChampionshipProfiles();
    primeMocks({ profiles: { ...profiles, championshipProfiles: profiles.championshipProfiles.map((profile) => (profile.code === 'CUP_CONTESTS' ? { ...profile, countedContestCount: 0 } : profile)) } });
    updateLeagueChampionshipSettingsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague({ platformChampionshipProfileId: 'b0000000-0000-4000-8000-000000000002' }))));

    renderCommissionerTools('/league/BIGDAWGS/admin/championships/edit');

    expect(await screen.findByTestId('edit-championships-counting-ALL_CONTESTS')).toHaveTextContent('5 of 5 final contests so far.');
    expect(screen.queryByTestId('championship-counting-none-note')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('edit-championships-counting-CUP_CONTESTS'));
    expect(screen.getByTestId('edit-championships-counting-CUP_CONTESTS')).toHaveTextContent('0 of 5 final contests so far.');
    expect(screen.getByTestId('championship-counting-none-note')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await waitFor(() => expect(updateLeagueChampionshipSettingsMock).toHaveBeenCalled());
    expect(updateLeagueChampionshipSettingsMock.mock.lastCall?.[0]).toMatchObject({ body: { platformChampionshipProfileId: 'b0000000-0000-4000-8000-000000000002' } });
  });

  it('hides the Hall of Lame for the whole league when the commissioner unticks it', async () => {
    primeMocks();
    updateLeagueChampionshipSettingsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague({ hallOfLameVisible: false }))));

    renderCommissionerTools('/league/BIGDAWGS/admin/championships/edit');

    const hallOfLame = await screen.findByTestId('edit-championships-hall-of-lame');
    expect(hallOfLame).toBeChecked();
    fireEvent.click(hallOfLame);
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await waitFor(() => expect(updateLeagueChampionshipSettingsMock).toHaveBeenCalledWith(expect.objectContaining({
      body: {
        championshipSwitch: 'ON',
        cupsSwitch: 'ON',
        cupName: 'Big Dawgs Cup',
        platformPointsProfileId: 'a0000000-0000-4000-8000-000000000001',
        customPoints: null,
        platformChampionshipProfileId: 'b0000000-0000-4000-8000-000000000001',
        hallOfLameVisible: false,
      },
    })));
    expect(await screen.findByTestId('league-settings-page')).toBeInTheDocument();
  });

  it('blocks saving custom points that are not whole numbers and says why next to the field with the bound the API sent, sending nothing', async () => {
    primeMocks();

    renderCommissionerTools('/league/BIGDAWGS/admin/championships/edit');

    fireEvent.click(await screen.findByTestId('edit-championships-points-custom'));
    fireEvent.change(screen.getByLabelText('Custom points'), { target: { value: '10, 2.5' } });
    expect(screen.getByTestId('championship-points-preview-empty')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    expect(await screen.findByText("Each place's points must be a whole number from 0 to 1000.")).toBeInTheDocument();
    expect(updateLeagueChampionshipSettingsMock).not.toHaveBeenCalled();
  });

  it('stays on the form with the reason when saving fails', async () => {
    primeMocks();
    updateLeagueChampionshipSettingsMock.mockResolvedValue({
      error: { error: { code: 'CUP_CUSTOM_POINTS_INVALID', message: 'A place never earns more than the place above it.' } },
    });

    renderCommissionerTools('/league/BIGDAWGS/admin/championships/edit');

    fireEvent.click(await screen.findByRole('button', { name: 'Save settings' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('The custom points are not valid.');
    expect(screen.getByTestId('edit-championships-page')).toBeInTheDocument();
  });

  it('says a change rescores open cups and this year at once, while crowned cups and years over keep theirs', async () => {
    primeMocks();

    renderCommissionerTools('/league/BIGDAWGS/admin/championships/edit');

    expect(await screen.findByTestId('championship-points-change-note')).toHaveTextContent(
      'A change rescores open cups and this year\'s championship at once, every contest in them included. Crowned cups and years already over keep the points and contests they were decided on.',
    );
  });

  it('shows an error with a retry, and no form, when the profiles cannot be read', async () => {
    primeMocks();
    listChampionshipProfilesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'down' } } });

    renderCommissionerTools('/league/BIGDAWGS/admin/championships/edit');

    expect(await screen.findByTestId('edit-championships-error')).toBeInTheDocument();
    expect(screen.queryByTestId('edit-championships-page')).not.toBeInTheDocument();
  });

  it('reads no plan list on League settings when the plan includes every section, since nothing is locked', async () => {
    primeMocks();

    renderCommissionerTools();

    expect(await screen.findByTestId('league-settings-championships-edit')).toBeInTheDocument();
    expect(screen.getByTestId('league-settings-event-emails-edit')).toBeInTheDocument();
    expect(listLeaguePlansMock).not.toHaveBeenCalled();
  });

  it('holds a loading line in a locked section until the plans arrive, never saying first that no plan names it', async () => {
    primeMocks({ league: { planEntitlements: buildPlanEntitlements({ features: ['EMAIL_CONTEST_OPENED'] }) } });
    let answer: (value: unknown) => void = () => undefined;
    listLeaguePlansMock.mockReturnValue(new Promise((resolve) => { answer = resolve; }));

    renderCommissionerTools();

    const eventEmails = within(await screen.findByTestId('league-settings-event-email-plans'));
    expect(eventEmails.getByText('Loading...')).toBeInTheDocument();
    expect(eventEmails.queryByText('Not included in your league\'s plan.')).not.toBeInTheDocument();
    answer(lockedPlanList());

    expect(await eventEmails.findByText('Included with Pro.')).toBeInTheDocument();
  });

  it('says only that the plan leaves Event emails out when the plans cannot be read', async () => {
    primeMocks({ league: { planEntitlements: buildPlanEntitlements({ features: ['EMAIL_CONTEST_OPENED'] }) } });
    listLeaguePlansMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Down' } } });

    renderCommissionerTools();

    const eventEmails = within(await screen.findByTestId('league-settings-event-email-plans'));
    expect(await eventEmails.findByText('Not included in your league\'s plan.')).toBeInTheDocument();
    expect(eventEmails.getByRole('link', { name: /See plans/ })).toBeInTheDocument();
  });

  it('opens on a plan with no championship features with every setting shown greyed beside the lowest plan that has it, and saves them as they stand', async () => {
    const own = buildCustomPointsProfile([5, 2]);
    const profiles = buildChampionshipProfiles();
    primeMocks({
      league: { platformPointsProfileId: own.id, planEntitlements: buildPlanEntitlements({ features: ['EMAIL_CONTEST_OPENED'] }) },
      profiles: { ...profiles, pointsProfiles: [...profiles.pointsProfiles, own] },
    });
    primeLockedPlanList();
    updateLeagueChampionshipSettingsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague())));

    renderCommissionerTools('/league/BIGDAWGS/admin/championships/edit');

    expect(await screen.findByTestId('edit-championships-championship')).toBeDisabled();
    expect(screen.getByTestId('edit-championships-cups')).toBeDisabled();
    expect(screen.getByLabelText('Championship name')).toBeDisabled();
    expect(screen.getByTestId('edit-championships-points-TOP_TEN')).toBeDisabled();
    expect(screen.getByLabelText('Custom points')).toBeDisabled();
    expect(screen.getByTestId('edit-championships-counting-CUP_CONTESTS')).toBeDisabled();
    expect(screen.getByTestId('edit-championships-hall-of-lame')).toBeDisabled();
    for (const part of ['name', 'points', 'counting']) {
      const note = within(screen.getByTestId(`edit-championships-${part}-plan`));
      expect(await note.findByText('Included with Premium.')).toBeInTheDocument();
      expect(note.getByRole('link', { name: 'See plans' })).toHaveAttribute('href', '/league/BIGDAWGS/admin/plan');
    }
    for (const part of ['championship', 'cups', 'hall-of-lame']) {
      expect(screen.getByTestId(`edit-championships-${part}-plan`)).toHaveTextContent('Included with Platinum.');
    }
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await waitFor(() => expect(updateLeagueChampionshipSettingsMock).toHaveBeenCalled());
    expect(updateLeagueChampionshipSettingsMock.mock.lastCall?.[0]).toMatchObject({
      body: { championshipSwitch: 'ON', cupsSwitch: 'ON', cupName: 'Big Dawgs Cup', platformPointsProfileId: own.id, customPoints: null, hallOfLameVisible: true },
    });
  });

  it('greys only the Hall of Lame without the record book, and saves it as it stands', async () => {
    primeMocks({ league: { hallOfLameVisible: false, planEntitlements: buildPlanEntitlements({ features: ['CHAMPIONSHIP', 'CUP_STANDINGS', 'CUP_SETTINGS'] }) } });
    primeLockedPlanList();
    updateLeagueChampionshipSettingsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague({ hallOfLameVisible: false }))));

    renderCommissionerTools('/league/BIGDAWGS/admin/championships/edit');

    expect(await screen.findByTestId('edit-championships-hall-of-lame')).toBeDisabled();
    expect(screen.getByTestId('edit-championships-hall-of-lame-plan')).toBeInTheDocument();
    expect(screen.getByTestId('edit-championships-cups')).toBeEnabled();
    expect(screen.getByLabelText('Championship name')).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(updateLeagueChampionshipSettingsMock).toHaveBeenCalled());
    expect(updateLeagueChampionshipSettingsMock.mock.lastCall?.[0]).toMatchObject({ body: { cupName: 'Big Dawgs Cup', platformPointsProfileId: 'a0000000-0000-4000-8000-000000000001', customPoints: null, hallOfLameVisible: false } });
  });

  it('turns cups off with the page\'s one save, saying nothing is deleted, with the championship kept on', async () => {
    primeMocks();
    updateLeagueChampionshipSettingsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague({ cupsSwitch: 'OFF' }))));

    renderCommissionerTools('/league/BIGDAWGS/admin/championships/edit');

    const cups = await screen.findByTestId('edit-championships-cups');
    expect(cups).toBeChecked();
    expect(screen.getByTestId('edit-championships-championship')).toBeChecked();
    expect(screen.getByText(/A year-long race for the Big Dawgs Cup/)).toBeInTheDocument();
    expect(screen.queryByTestId('edit-championships-off-note')).not.toBeInTheDocument();
    fireEvent.click(cups);
    expect(screen.getByTestId('edit-championships-off-note')).toHaveTextContent('What you turn off is hidden, not deleted. Scores keep counting');
    expect(updateLeagueChampionshipSettingsMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await waitFor(() => expect(updateLeagueChampionshipSettingsMock).toHaveBeenCalledTimes(1));
    expect(updateLeagueChampionshipSettingsMock.mock.lastCall?.[0]).toMatchObject({ path: { id: 'league-1' }, body: { championshipSwitch: 'ON', cupsSwitch: 'OFF' } });
  });

  it('shows a switched-off championship as off and not greyed, and turns it on again', async () => {
    primeMocks({ league: { championshipSwitch: 'OFF', planEntitlements: buildPlanEntitlements({ features: Object.values(PlanFeature).filter((feature) => feature !== 'CHAMPIONSHIP'), switchedOff: ['CHAMPIONSHIP'] }) } });
    updateLeagueChampionshipSettingsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague())));

    renderCommissionerTools('/league/BIGDAWGS/admin/championships/edit');

    const championship = await screen.findByTestId('edit-championships-championship');
    expect(championship).not.toBeChecked();
    expect(championship).toBeEnabled();
    expect(screen.queryByTestId('edit-championships-championship-plan')).not.toBeInTheDocument();
    expect(screen.getByTestId('edit-championships-off-note')).toBeInTheDocument();
    fireEvent.click(championship);
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await waitFor(() => expect(updateLeagueChampionshipSettingsMock).toHaveBeenCalled());
    expect(updateLeagueChampionshipSettingsMock.mock.lastCall?.[0]).toMatchObject({ body: { championshipSwitch: 'ON', cupsSwitch: 'ON' } });
  });

  it('sends a commissioner who opens Championship settings on an inactive league back to the read-only settings', async () => {
    primeMocks({ isActive: false });

    renderCommissionerTools('/league/BIGDAWGS/admin/championships/edit');

    expect(await screen.findByTestId('league-settings-page')).toBeInTheDocument();
    expect(screen.queryByTestId('edit-championships-page')).not.toBeInTheDocument();
  });
});

const FREE_PLAN = buildPlanEntitlements({
  plan: 'FREE',
  caps: { ENTRIES_PER_CONTEST: 20, SPORTS_LEAGUES_PER_YEAR: 1 },
  features: ['EMAIL_CONTEST_OPENED', 'EMAIL_CONTEST_RESULTS'],
  commissionerSelectable: true,
});

const PRO_PLAN = buildPlanEntitlements({
  plan: 'PRO',
  caps: { ENTRIES_PER_CONTEST: 50, SPORTS_LEAGUES_PER_YEAR: 3 },
  features: ['EMAIL_CONTEST_OPENED', 'EMAIL_CONTEST_RESULTS', 'CHAMPIONSHIP'],
  commissionerSelectable: true,
});

/** A move the API says stops and hides nothing (#3134). */
function planChange(plan: PlanChangeDto['plan'], overrides: Partial<PlanChangeDto> = {}): PlanChangeDto {
  return { plan, selectable: true, isUpgrade: false, entriesLimit: null, contestsOverEntries: [], sportLeaguesOver: null, hiddenFeatures: [], ...overrides };
}

/**
 * The plan usage read as the API answers it: what the league uses now, and what each move would
 * do (#3134). The page shows these answers; the test states them rather than working them out.
 */
function primeUsage(overrides: Partial<LeaguePlanUsageResponse> = {}) {
  getLeaguePlanUsageMock.mockResolvedValue(apiSuccess({
    // 2025 is still open beside 2026: each open championship year is its own row.
    years: [
      { championshipYear: 2025, sportLeagueIds: [NBA.id] },
      { championshipYear: 2026, sportLeagueIds: [PGA.id, NBA.id] },
    ],
    openContests: [
      { contestId: 'c-1', name: 'NBA Finals Picks', entryCount: 12 },
      { contestId: 'c-2', name: 'Masters Tiers Pool', entryCount: 34 },
    ],
    fullestOpenContest: { contestId: 'c-2', name: 'Masters Tiers Pool', entryCount: 34 },
    capUsage: { ENTRIES_PER_CONTEST: 34, SPORTS_LEAGUES_PER_YEAR: 2 },
    plansBelowUse: { ENTRIES_PER_CONTEST: ['FREE'], SPORTS_LEAGUES_PER_YEAR: ['FREE'] },
    planChanges: [
      planChange('FREE'),
      planChange('PRO'),
      planChange('PREMIUM', { isUpgrade: true }),
      planChange('PLATINUM', { isUpgrade: true, selectable: false }),
    ],
    upgradeTo: 'PREMIUM',
    ...overrides,
  } satisfies LeaguePlanUsageResponse));
}

/** No contest taking entries. */
const NO_OPEN_CONTESTS: Partial<LeaguePlanUsageResponse> = { openContests: [], fullestOpenContest: null, capUsage: { ENTRIES_PER_CONTEST: 0, SPORTS_LEAGUES_PER_YEAR: 2 }, plansBelowUse: { ENTRIES_PER_CONTEST: [], SPORTS_LEAGUES_PER_YEAR: ['FREE'] } };

/** Plans where Pro first sends "Ready for contests" and Premium first has championship settings. */
function lockedPlanList() {
  return apiSuccess(buildPlanListResponse([
    buildPlanEntitlements({ plan: 'FREE', features: ['EMAIL_CONTEST_OPENED'] }),
    buildPlanEntitlements({ plan: 'PRO', features: ['EMAIL_CONTEST_OPENED', 'EMAIL_EVENT_READY_FOR_CONTESTS'] }),
    buildPlanEntitlements({ plan: 'PREMIUM', features: ['EMAIL_CONTEST_OPENED', 'EMAIL_EVENT_READY_FOR_CONTESTS', 'CUP_SETTINGS'] }),
    buildPlanEntitlements(),
  ]));
}

function primeLockedPlanList() {
  listLeaguePlansMock.mockResolvedValue(lockedPlanList());
}

function primePlanList(overrides: Parameters<typeof buildPlanListResponse>[1] = {}) {
  listLeaguePlansMock.mockResolvedValue(apiSuccess(buildPlanListResponse([
    FREE_PLAN,
    PRO_PLAN,
    buildPlanEntitlements({ plan: 'PREMIUM', caps: { ENTRIES_PER_CONTEST: 100, SPORTS_LEAGUES_PER_YEAR: 10 }, commissionerSelectable: true }),
    buildPlanEntitlements(),
  ], overrides)));
}

describe('League plan', () => {
  it('shows the league\'s plan and its limits on League settings, with a Change to pick another', async () => {
    primeMocks({ league: { planEntitlements: FREE_PLAN } });

    renderCommissionerTools();

    const plan = within(await screen.findByTestId('league-settings-plan'));
    expect(plan.getByTestId('league-settings-plan-name')).toHaveTextContent('Free');
    expect(plan.getByTestId('league-settings-plan-cap-ENTRIES_PER_CONTEST')).toHaveTextContent('20');
    expect(plan.getByTestId('league-settings-plan-cap-SPORTS_LEAGUES_PER_YEAR')).toHaveTextContent('1');
    expect(plan.getByRole('link', { name: 'Change' })).toHaveAttribute('href', '/league/BIGDAWGS/admin/plan');
  });

  it('shows a plan with no limit set as unlimited', async () => {
    primeMocks();

    renderCommissionerTools();

    expect(await screen.findByTestId('league-settings-plan-name')).toHaveTextContent('Platinum');
    expect(screen.getByTestId('league-settings-plan-cap-ENTRIES_PER_CONTEST')).toHaveTextContent('Unlimited');
  });

  it('shows on League settings when the league\'s preview period ends, and offers a commissioner no way to extend it', async () => {
    primeMocks({ league: { planRenewsAt: '2027-04-24T12:00:00.000Z', giftEndsAt: '2027-04-24T12:00:00.000Z' } });

    renderCommissionerTools();

    expect(await screen.findByTestId('league-settings-plan-renews'))
      .toHaveTextContent(new Date('2027-04-24T12:00:00.000Z').toLocaleDateString());
    expect(screen.queryByTestId('league-settings-plan-extend')).not.toBeInTheDocument();
  });

  it('lets a root admin extend the league\'s preview period by the chosen months, naming the gifted plan the API gives and showing the new date', async () => {
    primeMocks({ isRootAdmin: true, leagueRole: 'MEMBER' });
    primePlanList({ previewPlan: 'PRO' });
    const extended = buildLeague({ planRenewsAt: '2027-10-24T12:00:00.000Z', giftEndsAt: '2027-10-24T12:00:00.000Z' });
    extendLeaguePlanRenewalMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(extended)));
    const { queryClient } = renderCommissionerTools();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    expect(await screen.findByText('Extend the Pro preview period to')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('league-settings-plan-extend-months'), { target: { value: '12' } });
    getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(extended)));
    fireEvent.click(screen.getByTestId('league-settings-plan-extend-submit'));

    expect(await screen.findByTestId('app-toast'))
      .toHaveTextContent(`The Pro preview period now ends on ${new Date('2027-10-24T12:00:00.000Z').toLocaleDateString()}`);
    expect(extendLeaguePlanRenewalMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' }, body: { months: 12 } }));
    await waitFor(() => expect(screen.getByTestId('league-settings-plan-renews')).toHaveTextContent(new Date('2027-10-24T12:00:00.000Z').toLocaleDateString()));
    expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey: listCustomerLeaguesQueryKey() }));
  });

  it('shows the reason when extending the gift fails, keeping the date', async () => {
    primeMocks({ isRootAdmin: true, league: { planRenewsAt: '2027-04-24T12:00:00.000Z', giftEndsAt: '2027-04-24T12:00:00.000Z' } });
    extendLeaguePlanRenewalMock.mockResolvedValue({ error: { error: { code: 'LEAGUE_NOT_FOUND', message: 'League not found' } } });

    renderCommissionerTools();

    fireEvent.click(await screen.findByTestId('league-settings-plan-extend-submit'));

    expect(await screen.findByText('League not found.')).toBeInTheDocument();
    expect(screen.getByTestId('league-settings-plan-renews')).toHaveTextContent(new Date('2027-04-24T12:00:00.000Z').toLocaleDateString());
  });

  it('shows Platinum as coming soon with no way to move there when the API says this viewer may not pick it, and says until when the plan the API names is gifted for its preview period', async () => {
    primeMocks({ league: { planEntitlements: FREE_PLAN, planRenewsAt: '2027-04-24T12:00:00.000Z', giftEndsAt: '2027-04-24T12:00:00.000Z' } });
    primePlanList({ previewPlan: 'PRO' });
    primeUsage(NO_OPEN_CONTESTS);

    renderCommissionerTools('/league/BIGDAWGS/admin/plan');

    expect(await screen.findByTestId('league-plan-card-PLATINUM-coming-soon')).toHaveTextContent('Coming soon');
    expect(screen.queryByTestId('league-plan-card-PLATINUM-move')).not.toBeInTheDocument();
    expect(screen.getByTestId('league-plan-card-PREMIUM-move')).toBeEnabled();
    expect(screen.getByTestId('league-plan-renews'))
      .toHaveTextContent(`Pro gifted for your preview period, until ${new Date('2027-04-24T12:00:00.000Z').toLocaleDateString()}.`);
  });

  it('says the preview period has ended, not that it is gifted, when the API answers no gift running, though the renewal date is ahead', async () => {
    primeMocks({ league: { planEntitlements: FREE_PLAN, planRenewsAt: '2027-04-24T12:00:00.000Z', giftEndsAt: null } });
    primePlanList();
    primeUsage(NO_OPEN_CONTESTS);

    renderCommissionerTools('/league/BIGDAWGS/admin/plan');

    expect(await screen.findByTestId('league-plan-renews'))
      .toHaveTextContent('Your Premium preview period has ended.');
  });

  it('lets a root admin move a league to Platinum when the API says this viewer may pick it', async () => {
    primeMocks({ isRootAdmin: true, leagueRole: 'MEMBER', league: { planEntitlements: FREE_PLAN } });
    primePlanList();
    primeUsage({ ...NO_OPEN_CONTESTS, planChanges: [planChange('PRO', { isUpgrade: true }), planChange('PLATINUM', { isUpgrade: true })] });
    updateLeaguePlanMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague())));

    renderCommissionerTools('/league/BIGDAWGS/admin/plan');

    fireEvent.click(await screen.findByTestId('league-plan-card-PLATINUM-move'));
    fireEvent.click(await screen.findByTestId('league-plan-confirm-save'));

    await waitFor(() => expect(updateLeaguePlanMock).toHaveBeenCalledWith(expect.objectContaining({ body: { plan: 'PLATINUM' } })));
  });

  it('compares every plan side by side: its limits, what every plan includes, and which features it has', async () => {
    primeMocks();
    primePlanList();
    primeUsage(NO_OPEN_CONTESTS);

    renderCommissionerTools('/league/BIGDAWGS/admin/plan');

    const table = within(await screen.findByTestId('plan-comparison-table'));
    const [head, ...sections] = table.getAllByRole('rowgroup');
    expect(within(head).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['What the plan includes', 'Free', 'Pro', 'Premium', 'Platinum']);
    expect(sections.map((section) => within(section).getAllByRole('rowheader')[0]?.textContent)).toEqual(['Limits', 'In every plan', 'Emails', 'Championships', 'History']);
    const entries = within(table.getByTestId('plan-comparison-row-ENTRIES_PER_CONTEST'));
    expect(entries.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['20', '50', '100', 'Unlimited']);
    const championship = within(table.getByTestId('plan-comparison-row-CHAMPIONSHIP'));
    expect(championship.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['Not included', 'Included', 'Included', 'Included']);
  });

  it('says what the league uses now could not load, in red with Try again, and reads it again on Try again', async () => {
    primeMocks({ league: { planEntitlements: PRO_PLAN } });
    primePlanList();
    getLeaguePlanUsageMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Down' } }, status: 500 });

    renderCommissionerTools('/league/BIGDAWGS/admin/plan');

    const error = await screen.findByTestId('league-plan-now-error');
    expect(error).toHaveTextContent("We couldn't load what the league uses now.");
    // What a move would do is part of that answer, so no move is offered without it.
    expect(screen.queryByTestId('league-plan-card-FREE-move')).not.toBeInTheDocument();
    primeUsage();
    fireEvent.click(within(error).getByRole('button', { name: 'Try again' }));

    expect(await screen.findByTestId('league-plan-now-entries')).toHaveTextContent('34 of 50 entries');
  });

  it('shows what the league uses now: its plan, each open championship year\'s sports leagues by name, and its fullest open contest against the plan\'s limits', async () => {
    primeMocks({ league: { planEntitlements: PRO_PLAN } });
    primePlanList();
    primeUsage();

    renderCommissionerTools('/league/BIGDAWGS/admin/plan');

    const now = within(await screen.findByTestId('league-plan-now'));
    expect(now.getByTestId('league-plan-now-plan')).toHaveTextContent('Pro');
    expect(await now.findByTestId('league-plan-now-sport-leagues-2025')).toHaveTextContent('1 of 3NBA');
    expect(now.getByTestId('league-plan-now-sport-leagues-2026')).toHaveTextContent('2 of 3PGA Tour, NBA');
    expect(now.getByText('Sports leagues in 2025')).toBeInTheDocument();
    expect(now.getByTestId('league-plan-now-entries')).toHaveTextContent('34 of 50 entriesMasters Tiers Pool');
    expect(screen.getByTestId('league-plan-card-PRO-current')).toHaveTextContent('Your plan');
    expect(screen.getByTestId('league-plan-card-PREMIUM-move')).toHaveTextContent('Move up to Premium');
    expect(screen.getByTestId('league-plan-card-FREE-move')).toHaveTextContent('Move to Free');
  });

  it('counts one entry against a plan\'s limit in the plural, "1 of 50 entries"', async () => {
    primeMocks({ league: { planEntitlements: PRO_PLAN } });
    primePlanList();
    primeUsage({ fullestOpenContest: { contestId: 'c-2', name: 'Masters Tiers Pool', entryCount: 1 } });

    renderCommissionerTools('/league/BIGDAWGS/admin/plan');

    expect(await screen.findByTestId('league-plan-now-entries')).toHaveTextContent('1 of 50 entries');
  });

  it('says under a plan\'s limit what the league uses where the API says it is over, comparing nothing itself', async () => {
    primeMocks({ league: { planEntitlements: PRO_PLAN } });
    primePlanList();
    primeUsage();

    renderCommissionerTools('/league/BIGDAWGS/admin/plan');

    expect(await screen.findByTestId('plan-comparison-over-ENTRIES_PER_CONTEST-FREE')).toHaveTextContent('You use 34');
    expect(screen.getByTestId('plan-comparison-over-SPORTS_LEAGUES_PER_YEAR-FREE')).toHaveTextContent('You use 2');
    expect(screen.queryByTestId('plan-comparison-over-ENTRIES_PER_CONTEST-PRO')).not.toBeInTheDocument();
  });

  it('shows no use under any limit when the API names no plan as below it, whatever the numbers', async () => {
    primeMocks({ league: { planEntitlements: PRO_PLAN } });
    primePlanList();
    primeUsage({ plansBelowUse: { ENTRIES_PER_CONTEST: [], SPORTS_LEAGUES_PER_YEAR: [] } });

    renderCommissionerTools('/league/BIGDAWGS/admin/plan');

    expect(await screen.findByTestId('league-plan-now-entries')).toHaveTextContent('34 of 50 entries');
    expect(screen.getByTestId('plan-comparison-row-ENTRIES_PER_CONTEST')).not.toHaveTextContent('You use');
  });

  it('confirms a move down first, naming the first three contests the API lists over its entry limit and how many more, the sports leagues and the features it hides', async () => {
    primeMocks({ league: { planEntitlements: PRO_PLAN } });
    primePlanList();
    primeUsage({
      planChanges: [
        planChange('FREE', {
          entriesLimit: 20,
          // Fullest first, as the API sends them.
          contestsOverEntries: [
            { contestId: 'c-1', name: 'Masters Tiers Pool', entryCount: 34 },
            { contestId: 'c-3', name: 'Open Draft', entryCount: 25 },
            { contestId: 'c-4', name: 'Derby Draw', entryCount: 22 },
            { contestId: 'c-2', name: 'Finals Picks', entryCount: 21 },
          ],
          sportLeaguesOver: { championshipYear: 2026, sportLeagueIds: [PGA.id, NBA.id], limit: 1 },
          hiddenFeatures: ['CHAMPIONSHIP'],
        }),
        planChange('PREMIUM', { isUpgrade: true }),
      ],
    });
    renderCommissionerTools('/league/BIGDAWGS/admin/plan');
    await screen.findByTestId('league-plan-now-entries');

    fireEvent.click(await screen.findByTestId('league-plan-card-FREE-move'));

    const confirm = within(screen.getByTestId('league-plan-confirm'));
    expect(confirm.getByText('Move to Free?')).toBeInTheDocument();
    expect(confirm.getByTestId('league-plan-confirm-entries')).toHaveTextContent(
      'On Free these contests keep their entries, but each takes no new entries past 20.',
    );
    const overLimit = within(confirm.getByRole('region', { name: 'Over 20 entries' }));
    expect(overLimit.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Masters Tiers Pool34 entries', 'Open Draft25 entries', 'Derby Draw22 entries',
    ]);
    expect(confirm.getByTestId('league-plan-confirm-contests-more')).toHaveTextContent('And 1 more.');
    expect(confirm.getByTestId('league-plan-confirm-locked')).toHaveTextContent('Locked on Free');
    // Why they are locked, not lost, sits behind the label's (?), not on the page.
    expect(confirm.queryByText('They come back as they were when you move up again.')).not.toBeInTheDocument();
    expect(confirm.getByTestId('league-plan-confirm-locked-help')).toBeInTheDocument();
    expect(confirm.getByTestId('league-plan-confirm-sport-leagues')).toHaveTextContent('2026\'s contests use 2 sports leagues: PGA Tour, NBA. Free allows 1 a year, so new contests in 2026 can use only these.');
    expect(within(confirm.getByTestId('league-plan-confirm-locked')).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['League championship']);
    expect(updateLeaguePlanMock).not.toHaveBeenCalled();
  });

  it('moves up with no warnings, since a higher plan stops and hides nothing', async () => {
    primeMocks({ league: { planEntitlements: PRO_PLAN } });
    primePlanList();
    primeUsage();
    renderCommissionerTools('/league/BIGDAWGS/admin/plan');
    await screen.findByTestId('league-plan-now-entries');

    fireEvent.click(await screen.findByTestId('league-plan-card-PREMIUM-move'));

    const confirm = within(screen.getByTestId('league-plan-confirm'));
    expect(confirm.getByText('Move to Premium?')).toBeInTheDocument();
    expect(confirm.queryByTestId('league-plan-confirm-entries')).not.toBeInTheDocument();
    expect(confirm.queryByTestId('league-plan-confirm-sport-leagues')).not.toBeInTheDocument();
    expect(confirm.queryByTestId('league-plan-confirm-locked')).not.toBeInTheDocument();
  });

  it('moves the league to the confirmed plan in one request and shows it as Your plan', async () => {
    primeMocks();
    primePlanList();
    primeUsage();
    updateLeaguePlanMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague({ planEntitlements: FREE_PLAN }))));
    const { queryClient } = renderCommissionerTools('/league/BIGDAWGS/admin/plan');
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    fireEvent.click(await screen.findByTestId('league-plan-card-FREE-move'));
    getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(buildLeague({ planEntitlements: FREE_PLAN }))));
    fireEvent.click(screen.getByTestId('league-plan-confirm-save'));

    expect(await screen.findByTestId('league-plan-card-FREE-current')).toHaveTextContent('Your plan');
    expect(screen.queryByTestId('league-plan-confirm')).not.toBeInTheDocument();
    expect(updateLeaguePlanMock).toHaveBeenCalledTimes(1);
    expect(updateLeaguePlanMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' }, body: { plan: 'FREE' } }));
    expect(screen.getByTestId('app-toast')).toHaveTextContent('Big Dawgs is now on Free');
    // The root admin's league list shows each league's plan.
    expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey: listCustomerLeaguesQueryKey() }));
  });

  it('offers a move back to the plan just left, since the usage read is asked again after a move', async () => {
    primeMocks();
    primePlanList();
    primeUsage();
    updateLeaguePlanMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague({ planEntitlements: FREE_PLAN }))));
    renderCommissionerTools('/league/BIGDAWGS/admin/plan');

    fireEvent.click(await screen.findByTestId('league-plan-card-FREE-move'));
    getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(buildLeague({ planEntitlements: FREE_PLAN }))));
    // From Free the API offers no move to Free, and states what each of the others would do.
    primeUsage({ planChanges: [planChange('PRO', { isUpgrade: true }), planChange('PREMIUM', { isUpgrade: true }), planChange('PLATINUM', { isUpgrade: true })] });
    fireEvent.click(screen.getByTestId('league-plan-confirm-save'));

    expect(await screen.findByTestId('league-plan-card-PLATINUM-move')).toHaveTextContent('Move up to Platinum');
    expect(screen.getByTestId('league-plan-card-FREE-current')).toBeInTheDocument();
  });

  it('closes the confirm on Keep, changing nothing', async () => {
    primeMocks();
    primePlanList();
    primeUsage();
    renderCommissionerTools('/league/BIGDAWGS/admin/plan');

    fireEvent.click(await screen.findByTestId('league-plan-card-FREE-move'));
    fireEvent.click(screen.getByRole('button', { name: 'Keep Platinum' }));

    expect(screen.queryByTestId('league-plan-confirm')).not.toBeInTheDocument();
    expect(updateLeaguePlanMock).not.toHaveBeenCalled();
  });

  it('lets a root admin who is not a commissioner change the plan', async () => {
    primeMocks({ isRootAdmin: true, leagueRole: 'MEMBER' });
    primePlanList();
    primeUsage();
    updateLeaguePlanMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague({ planEntitlements: FREE_PLAN }))));

    renderCommissionerTools('/league/BIGDAWGS/admin/plan');

    fireEvent.click(await screen.findByTestId('league-plan-card-FREE-move'));
    fireEvent.click(screen.getByTestId('league-plan-confirm-save'));

    await waitFor(() => expect(updateLeaguePlanMock).toHaveBeenCalledWith(expect.objectContaining({ body: { plan: 'FREE' } })));
  });

  it('keeps the confirm open with the reason when the change fails', async () => {
    primeMocks();
    primePlanList();
    primeUsage();
    updateLeaguePlanMock.mockResolvedValue({
      error: { error: { code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE', message: 'Inactive leagues are read-only outside lifecycle actions' } },
    });

    renderCommissionerTools('/league/BIGDAWGS/admin/plan');

    fireEvent.click(await screen.findByTestId('league-plan-card-FREE-move'));
    fireEvent.click(screen.getByTestId('league-plan-confirm-save'));

    expect(await screen.findByTestId('league-plan-confirm-error')).toHaveTextContent('This league is inactive, so it takes no changes until a commissioner activates it again.');
    expect(screen.getByTestId('league-plan-confirm')).toBeInTheDocument();
  });

  it('says the plans are unavailable, offering no move, when they cannot be loaded', async () => {
    primeMocks();
    primeUsage();
    listLeaguePlansMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Down' } } });

    renderCommissionerTools('/league/BIGDAWGS/admin/plan');

    expect(await screen.findByText("We couldn't load the plans.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByTestId('league-plan-card-FREE-move')).not.toBeInTheDocument();
  });

  it('opens the Plan page from the old Choose a plan link', async () => {
    primeMocks();
    primePlanList();
    primeUsage();

    renderCommissionerTools('/league/BIGDAWGS/admin/plan/edit');

    expect(await screen.findByTestId('league-plan-page')).toBeInTheDocument();
  });

  it('sends a commissioner who opens the Plan page on an inactive league back to the read-only settings, where Change is unavailable', async () => {
    primeMocks({ isActive: false });

    renderCommissionerTools('/league/BIGDAWGS/admin/plan');

    expect(await screen.findByTestId('league-settings-page')).toBeInTheDocument();
    expect(screen.queryByTestId('league-plan-page')).not.toBeInTheDocument();
    expect(screen.getByTestId('league-settings-plan-edit')).toHaveAttribute('aria-disabled', 'true');
  });
});

// The leagues list is only touched by delete; it must drop the league.
describe('League payments', () => {
  it('lists the league\'s payments on League settings, newest first, each linking to its contest\'s one page', async () => {
    primeMocks();
    listLeaguePaymentsMock.mockResolvedValue(apiSuccess({
      payments: [
        {
          id: '0f6e3c1a-1111-4b4b-9c9c-000000000002',
          paidAt: '2026-10-24T15:00:00.000Z',
          amountCents: 0,
          description: 'Masters Pool: 50 to 100 entries, free while payments are off',
          grantReason: null,
          contest: { id: 'contest-1', status: 'OPEN' },
          payer: { id: 'user-1', name: 'Casey Commissioner' },
        },
        {
          id: '0f6e3c1a-1111-4b4b-9c9c-000000000001',
          paidAt: '2026-10-23T15:00:00.000Z',
          amountCents: 0,
          description: 'Old Pool: up to 50 entries, free while payments are off',
          grantReason: null,
          contest: null,
          payer: null,
        },
        {
          id: '0f6e3c1a-1111-4b4b-9c9c-000000000000',
          paidAt: '2026-10-22T15:00:00.000Z',
          amountCents: 0,
          description: 'Live Pool: up to 50 entries, free while payments are off',
          grantReason: null,
          contest: { id: 'contest-2', status: 'ACTIVE' },
          payer: null,
        },
      ],
    }));

    renderCommissionerTools();

    const payments = within(await screen.findByTestId('league-payments'));
    const lines = await payments.findAllByTestId(/^league-payment-/);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toHaveTextContent('Casey Commissioner');
    expect(lines[0]).toHaveTextContent('$0');
    expect(within(lines[0]).getByRole('link', { name: 'Masters Pool: 50 to 100 entries, free while payments are off' }))
      .toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-1');
    // A deleted contest's line keeps its description, with nothing to link to.
    expect(within(lines[1]).queryByRole('link')).not.toBeInTheDocument();
    expect(within(lines[2]).getByRole('link', { name: 'Live Pool: up to 50 entries, free while payments are off' }))
      .toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-2');
    expect(listLeaguePaymentsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
  });

  it('says there are no payments yet when the league has none', async () => {
    primeMocks();

    renderCommissionerTools();

    expect(await screen.findByTestId('league-payments-empty')).toHaveTextContent('No payments yet.');
  });
});

describe('League settings delete and the leagues list', () => {
  it('reads the leagues list again before leaving a deleted league, so nothing offers it', async () => {
    primeMocks({ isActive: false });
    deleteLeagueMock.mockResolvedValue(apiSuccess(deleteLeagueData()));
    const { queryClient } = renderCommissionerTools();
    queryClient.setQueryData(listLeaguesQueryKey(), listLeaguesData([buildLeague({ status: LeagueStatus.INACTIVE })]));

    fireEvent.click(await screen.findByRole('button', { name: 'Delete league' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Delete league' }));
    fireEvent.change(dialog.getByLabelText('Type BIGDAWGS'), { target: { value: 'BIGDAWGS' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Delete league' }));

    await screen.findByTestId('welcome-page');
    expect(queryClient.getQueryData(listLeaguesQueryKey())).toMatchObject({ leagues: [] });
  });
});

describe('Favorite sports and event emails', () => {
  it('says on League settings that a new league has no favorites yet, with an Edit to choose', async () => {
    primeMocks();

    renderCommissionerTools();

    const card = within(await screen.findByTestId('league-settings-event-emails'));
    expect(card.getByText('Favorite sports')).toBeInTheDocument();
    expect(await card.findByTestId('league-settings-event-emails-sport-leagues')).toHaveTextContent('None yet');
    expect(card.getByRole('link', { name: 'Edit' })).toHaveAttribute('href', '/league/BIGDAWGS/admin/event-emails/edit');
  });

  it('counts the league\'s favorites on League settings as the API lists them', async () => {
    primeMocks({ favorites: { favoriteSportLeagueIds: [NBA.id, PGA.id, LPGA.id] } });

    renderCommissionerTools();

    expect(await screen.findByText('3 sport leagues')).toBeInTheDocument();
  });

  it('lists the active sport leagues in groups by sport, keeping the order the API lists them in (basketball before golf, PGA Tour before LPGA Tour), with a star pressed for a favorite and its sport\'s favorite count', async () => {
    primeMocks({ favorites: { favoriteSportLeagueIds: [NBA.id] } });

    renderCommissionerTools('/league/BIGDAWGS/admin/event-emails/edit');

    const golf = within(await screen.findByTestId('edit-event-emails-sport-GOLF'));
    const basketball = within(screen.getByTestId('edit-event-emails-sport-BASKETBALL'));
    expect(screen.getByTestId('edit-event-emails-sport-BASKETBALL').compareDocumentPosition(screen.getByTestId('edit-event-emails-sport-GOLF')))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByTestId('edit-event-emails-sport-GOLF')).toHaveTextContent(/^Golf\s*0 favorites\s*PGA Tour\s*LPGA Tour$/);
    expect(basketball.getByTestId('edit-event-emails-sport-BASKETBALL-count')).toHaveTextContent('1 favorite');
    expect(basketball.getByTestId(`edit-event-emails-row-${NBA.id}`)).toHaveAttribute('aria-current', 'true');
    expect(basketball.getByTestId(`edit-event-emails-row-${WNBA.id}`)).not.toHaveAttribute('aria-current');
    expect(basketball.getByRole('button', { name: 'Favorite NBA' })).toHaveAttribute('aria-pressed', 'true');
    expect(basketball.getByRole('button', { name: 'Favorite WNBA' })).toHaveAttribute('aria-pressed', 'false');
    expect(golf.getByRole('button', { name: 'Favorite PGA Tour' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText('Champions Tour')).not.toBeInTheDocument();
  });

  it('saves the starred sport leagues, keeping an inactive favorite, and returns to League settings showing the new count', async () => {
    primeMocks({ favorites: { favoriteSportLeagueIds: [CHAMPIONS.id] } });
    updateLeagueEventEmailSettingsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague())));

    renderCommissionerTools('/league/BIGDAWGS/admin/event-emails/edit');

    fireEvent.click(await screen.findByRole('button', { name: 'Favorite PGA Tour' }));
    fireEvent.click(screen.getByRole('button', { name: 'Favorite NBA' }));
    fireEvent.click(screen.getByRole('button', { name: 'Favorite NBA' }));
    fireEvent.click(screen.getByRole('button', { name: 'Favorite WNBA' }));
    expect(screen.getByRole('button', { name: 'Favorite NBA' })).toHaveAttribute('aria-pressed', 'false');
    getLeagueFavoriteSportLeaguesMock.mockResolvedValue(apiSuccess({ favoriteSportLeagueIds: [WNBA.id, CHAMPIONS.id, PGA.id] }));
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    expect(await screen.findByText('3 sport leagues')).toBeInTheDocument();
    expect(updateLeagueEventEmailSettingsMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('app-toast')).toHaveTextContent('Favorite sports saved');
    const { body } = z.object({ body: z.object({ favoriteSportLeagueIds: z.array(z.string()) }) }).parse(updateLeagueEventEmailSettingsMock.mock.calls[0]?.[0]);
    expect([...body.favoriteSportLeagueIds].sort()).toEqual([CHAMPIONS.id, PGA.id, WNBA.id].sort());
    expect(updateLeagueEventEmailSettingsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
  });

  it('clears every favorite with Clear favorites, so the league hears about every sport league again', async () => {
    primeMocks({ favorites: { favoriteSportLeagueIds: [NBA.id, PGA.id] } });
    updateLeagueEventEmailSettingsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague())));

    renderCommissionerTools('/league/BIGDAWGS/admin/event-emails/edit');

    fireEvent.click(await screen.findByTestId('edit-event-emails-none'));
    for (const name of ['PGA Tour', 'LPGA Tour', 'NBA', 'WNBA']) {
      expect(screen.getByRole('button', { name: `Favorite ${name}` })).toHaveAttribute('aria-pressed', 'false');
    }
    expect(screen.getByTestId('edit-event-emails-none')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await waitFor(() => expect(updateLeagueEventEmailSettingsMock).toHaveBeenCalledWith(expect.objectContaining({
      body: { favoriteSportLeagueIds: [], eventEmailDelivery: 'PER_EVENT' },
    })));
  });

  it('starts a league on an email for each event, saves a switch to the weekly digest, and shows it on League settings', async () => {
    primeMocks();
    const saved = buildLeague({ eventEmailDelivery: 'WEEKLY_DIGEST' });
    updateLeagueEventEmailSettingsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(saved)));

    renderCommissionerTools('/league/BIGDAWGS/admin/event-emails/edit');

    expect(await screen.findByTestId('edit-event-emails-delivery-PER_EVENT')).toBeChecked();
    expect(screen.getByTestId('edit-event-emails-delivery-WEEKLY_DIGEST')).toHaveTextContent('One email early each Monday listing the next two weeks\' events');
    fireEvent.click(screen.getByTestId('edit-event-emails-delivery-WEEKLY_DIGEST'));
    expect(screen.getByTestId('edit-event-emails-delivery-WEEKLY_DIGEST')).toBeChecked();
    getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(saved)));
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    expect(await screen.findByTestId('league-settings-event-emails-delivery')).toHaveTextContent('Weekly digest');
    expect(updateLeagueEventEmailSettingsMock).toHaveBeenCalledWith(expect.objectContaining({
      body: { favoriteSportLeagueIds: [], eventEmailDelivery: 'WEEKLY_DIGEST' },
    }));
  });

  it('greys the delivery choice with the plan that has it on a plan without "Coming up soon", and saves an email for each event even if the digest was chosen before', async () => {
    primeMocks({ league: { eventEmailDelivery: 'WEEKLY_DIGEST', planEntitlements: buildPlanEntitlements({ features: ['EMAIL_EVENT_READY_FOR_CONTESTS'] }) } });
    primeLockedPlanList();
    updateLeagueEventEmailSettingsMock.mockResolvedValue(apiSuccess(updateLeagueDetailsData(buildLeague())));

    const view = renderCommissionerTools('/league/BIGDAWGS/admin/event-emails/edit');

    await screen.findByTestId('edit-event-emails-page');
    expect(screen.getByTestId('edit-event-emails-delivery-WEEKLY_DIGEST')).toBeDisabled();
    expect(screen.getByTestId('edit-event-emails-delivery-PER_EVENT')).toBeDisabled();
    expect(await within(screen.getByTestId('edit-event-emails-delivery-plan')).findByText('Included with Platinum.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(updateLeagueEventEmailSettingsMock).toHaveBeenCalledWith(expect.objectContaining({
      body: { favoriteSportLeagueIds: [], eventEmailDelivery: 'PER_EVENT' },
    })));
    view.unmount();

    renderCommissionerTools();
    await screen.findByTestId('league-settings-event-emails-sport-leagues');
    const delivery = within(screen.getByTestId('league-settings-event-emails-delivery'));
    expect(await delivery.findByText('Included with Platinum.')).toBeInTheDocument();
    expect(delivery.getByRole('link', { name: 'See plans' })).toHaveAttribute('href', '/league/BIGDAWGS/admin/plan');
    expect(delivery.queryByText('Weekly digest')).not.toBeInTheDocument();
  });

  it('stays on the form with the reason when saving fails', async () => {
    primeMocks();
    updateLeagueEventEmailSettingsMock.mockResolvedValue({
      error: { error: { code: 'SPORT_LEAGUE_NOT_FOUND', message: 'Not a sport league: sl-gone' } },
    });

    renderCommissionerTools('/league/BIGDAWGS/admin/event-emails/edit');

    fireEvent.click(await screen.findByRole('button', { name: 'Save settings' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Sport league not found.');
    expect(screen.getByTestId('edit-event-emails-page')).toBeInTheDocument();
  });

  it('shows an error instead of the form when the sport leagues cannot be loaded, offering nothing to save', async () => {
    primeMocks();
    listSportLeaguesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Sport leagues are down' } } });

    renderCommissionerTools('/league/BIGDAWGS/admin/event-emails/edit');

    expect(await screen.findByTestId('edit-event-emails-error')).toHaveTextContent('Something went wrong. Please try again.');
    expect(screen.queryByTestId('edit-event-emails-page')).not.toBeInTheDocument();
  });

  it('shows an error instead of the form when the favorites cannot be loaded, offering nothing to save', async () => {
    primeMocks();
    getLeagueFavoriteSportLeaguesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Favorites are down' } } });

    renderCommissionerTools('/league/BIGDAWGS/admin/event-emails/edit');

    expect(await screen.findByTestId('edit-event-emails-favorites-error')).toBeInTheDocument();
    expect(screen.queryByTestId('edit-event-emails-page')).not.toBeInTheDocument();
  });

  it('keeps Favorite sports on every plan, and shows Event emails as a locked section naming the lowest plan with either email, linking to the plans', async () => {
    primeMocks({ league: { planEntitlements: buildPlanEntitlements({ features: ['EMAIL_CONTEST_OPENED'] }) } });
    primeLockedPlanList();

    const view = renderCommissionerTools();

    const eventEmails = within(await screen.findByTestId('league-settings-event-email-plans'));
    expect(await eventEmails.findByText('Included with Pro.')).toBeInTheDocument();
    expect(eventEmails.getByRole('link', { name: /See plans/ })).toHaveAttribute('href', '/league/BIGDAWGS/admin/plan');
    const favorites = within(screen.getByTestId('league-settings-event-emails'));
    expect(favorites.getByRole('link', { name: 'Edit' })).toHaveAttribute('href', '/league/BIGDAWGS/admin/event-emails/edit');
    fireEvent.click(screen.getByTestId('league-settings-event-emails-help'));
    expect(screen.getByTestId('league-settings-event-emails-help-callout')).toHaveTextContent('Your favorites come first when you set up contests.');
    expect(screen.getByTestId('league-settings-event-emails-help-callout')).not.toHaveTextContent('emailed');
    view.unmount();

    renderCommissionerTools('/league/BIGDAWGS/admin/event-emails/edit');
    fireEvent.click(await screen.findByTestId('edit-event-emails-page-help'));
    expect(screen.getByTestId('edit-event-emails-page-help-callout')).toHaveTextContent('Star the sport leagues your league plays most. They come first when you set up contests.');
    expect(screen.getByTestId('edit-event-emails-page-help-callout')).not.toHaveTextContent('email');
    expect(screen.getByTestId('edit-event-emails-delivery-WEEKLY_DIGEST')).toBeDisabled();
  });

  it('offers the choice on a plan with only "Ready for contests", promising only that email there and on League settings', async () => {
    primeMocks({ league: { planEntitlements: buildPlanEntitlements({ features: ['EMAIL_EVENT_READY_FOR_CONTESTS'] }) } });

    const view = renderCommissionerTools('/league/BIGDAWGS/admin/event-emails/edit');

    fireEvent.click(await screen.findByTestId('edit-event-emails-page-help'));
    const help = screen.getByTestId('edit-event-emails-page-help-callout');
    expect(help).toHaveTextContent('commissioners get an email once each of their events is ready for contests');
    expect(help).not.toHaveTextContent('10 days');
    view.unmount();

    renderCommissionerTools();
    fireEvent.click(await screen.findByTestId('league-settings-event-emails-help'));
    expect(screen.getByTestId('league-settings-event-emails-help-callout')).toHaveTextContent('Commissioners are emailed when one of their events is ready for contests.');
  });

  it('promises only the "Coming up soon" email on a plan without "Ready for contests"', async () => {
    primeMocks({ league: { planEntitlements: buildPlanEntitlements({ features: ['EMAIL_EVENT_COMING_UP'] }) } });

    const view = renderCommissionerTools('/league/BIGDAWGS/admin/event-emails/edit');

    fireEvent.click(await screen.findByTestId('edit-event-emails-page-help'));
    expect(screen.getByTestId('edit-event-emails-page-help-callout')).toHaveTextContent('commissioners get an email about 10 days before each of their events. With no favorites');
    view.unmount();

    renderCommissionerTools();
    fireEvent.click(await screen.findByTestId('league-settings-event-emails-help'));
    expect(screen.getByTestId('league-settings-event-emails-help-callout')).toHaveTextContent('Commissioners are emailed when one of their events is coming up.');
  });

  it('promises both emails on a plan with both', async () => {
    primeMocks();

    renderCommissionerTools('/league/BIGDAWGS/admin/event-emails/edit');

    fireEvent.click(await screen.findByTestId('edit-event-emails-page-help'));
    expect(screen.getByTestId('edit-event-emails-page-help-callout')).toHaveTextContent('commissioners get an email about 10 days before each of their events and another once it\'s ready for contests');
  });

  it('sends a commissioner who opens Favorite sports on an inactive league back to the read-only settings', async () => {
    primeMocks({ isActive: false });

    renderCommissionerTools('/league/BIGDAWGS/admin/event-emails/edit');

    expect(await screen.findByTestId('league-settings-page')).toBeInTheDocument();
    expect(screen.queryByTestId('edit-event-emails-page')).not.toBeInTheDocument();
    expect(screen.getByTestId('league-settings-event-emails-edit')).toHaveAttribute('aria-disabled', 'true');
  });
});
