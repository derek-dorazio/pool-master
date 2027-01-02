import { PlanFeature, ContestType } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, vi } from 'vitest';
import type { ContestDetailDto, ContestExpansionResponse, ContestManagementDetailDto, ContestStartDto, SportEventDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { Toaster } from '@/features/shared/ui';
import { AuthProvider } from '@/features/auth/auth-provider';
import { ShellNavigation } from '@/features/app-shell/navigation/shell-navigation';
import { apiSuccess, buildCurrentUser, buildLeague, buildLeagueMembership, getLeagueByCodeData } from '@/features/leagues/test/fixtures';
import { buildPlanEntitlements } from '@/features/plans/test/fixtures';
import { CommissionerRouteGuard, MemberRouteGuard } from '@/routes/route-guards';
import { EditContestPage } from '../edit-contest-page';
import { ManageContestPage } from '../manage-contest/manage-contest-page';
import { buildContest, buildContestSportEvent, buildManagedContest, buildSportEvent } from './contest-admin-fixtures';
import { contestStatusFixture } from './contest-status-fixture';
import { eventRoundsResponse, TOURNAMENT_ROUND_SLOTS } from './round-slots';

/** The scoring each fixture contest's configuration carries, typed by its contest type (#3379). */
export const GOLF_SCORING = { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } } as const;
export const BRACKET_SCORING = { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } } as const;
export const SQUARES_SCORING = { scoringDefinition: 'SQUARES_PERIOD_WIN' } as const;

/** The API calls Manage contest and Edit contest make, one mock each. */
export const manageContestMocks = {
  deleteContest: vi.fn(),
  expandContest: vi.fn(),
  getContestExpansion: vi.fn(),
  grantContestExpansion: vi.fn(),
  getContestConfiguration: vi.fn(),
  getCurrentUser: vi.fn(),
  getEvent: vi.fn(),
  previewRosterPicks: vi.fn(),
  getLeagueByCode: vi.fn(),
  getSelectionState: vi.fn(),
  listEventRounds: vi.fn(),
  runContestDraw: vi.fn(),
  setContestCoverage: vi.fn(),
  listContestStarts: vi.fn(),
  getContest: vi.fn(),
  getContestStatus: vi.fn(),
  listLeagueSquads: vi.fn(),
  openContest: vi.fn(),
  refreshToken: vi.fn(),
  updateContestConfiguration: vi.fn(),
};

/** Answers the API with the mocks, for a test file that draws either page. */
export function bindManageContestMocks() {
  const { getCurrentUser: getUser, ...rest } = manageContestMocks;
  bindApiMocks({ ...rest, getUser });
  afterEach(() => { for (const mock of Object.values(manageContestMocks)) mock.mockReset(); });
}

/** Draws the page at `path` inside the commissioner guards, with the app messages. */
export function renderAt(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{
    element: <AuthProvider><Outlet /><Toaster /></AuthProvider>,
    children: [{
      element: <MemberRouteGuard />,
      children: [{
        path: '/league/:leagueCode/admin',
        element: <CommissionerRouteGuard />,
        children: [{
          element: <><ShellNavigation /><Outlet /></>,
          children: [
            { path: 'contests', element: <div data-testid="contests-list-destination" /> },
            { path: 'contests/:contestId', element: <ManageContestPage /> },
            { path: 'contests/:contestId/edit', element: <EditContestPage /> },
          ],
        }],
      }],
    }],
  }], { initialEntries: [path] });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** A Free contest's entries: 12 of its plan's 20, with the Free price list's bands on offer. */
export function buildExpansion(overrides: Partial<ContestExpansionResponse> = {}): ContestExpansionResponse {
  return {
    entriesPerContest: 20,
    entryCount: 12,
    expandedTo: null,
    expandable: true,
    paymentsEnabled: false,
    offers: [
      { entriesPerContest: 50, priceCents: 1000 },
      { entriesPerContest: 100, priceCents: 2000 },
    ],
    ...overrides,
  };
}

/** Answers every read the pages make, each as a contest in Set up unless told otherwise. */
export function primeMocks({
  isLeagueInactive = false,
  contest = buildContest(),
  event = buildSportEvent(),
  managedContest = buildManagedContest(),
  features = Object.values(PlanFeature),
  expansion = buildExpansion(),
  isRootAdmin = false,
}: {
  /** The API refuses every change to the league's contests. */
  isLeagueInactive?: boolean;
  features?: PlanFeature[];
  expansion?: ContestExpansionResponse;
  isRootAdmin?: boolean;
  contest?: ContestDetailDto;
  event?: SportEventDto;
  managedContest?: ContestManagementDetailDto;
} = {}) {
  manageContestMocks.getCurrentUser.mockResolvedValue(apiSuccess({ user: buildCurrentUser({ isRootAdmin }) }));
  manageContestMocks.refreshToken.mockResolvedValue({ data: null });
  manageContestMocks.getLeagueByCode.mockResolvedValue(apiSuccess({
    ...getLeagueByCodeData(buildLeague({ planEntitlements: buildPlanEntitlements({ features }) }), { membership: buildLeagueMembership() }),
    ...(isLeagueInactive ? { changeRefusal: 'LEAGUE_INACTIVE' as const } : {}),
  }));
  manageContestMocks.getContest.mockResolvedValue(apiSuccess({ contest }));
  manageContestMocks.getContestStatus.mockResolvedValue(apiSuccess(contestStatusFixture(contest)));
  manageContestMocks.getContestConfiguration.mockResolvedValue(apiSuccess({ contest: managedContest }));
  manageContestMocks.getEvent.mockResolvedValue(apiSuccess({ event }));
  manageContestMocks.getContestExpansion.mockResolvedValue(apiSuccess(expansion));
}

/** A start the API says the contest can move to (#3960): by default the PGA Championship. */
export function contestStart(overrides: Partial<ContestStartDto> = {}): ContestStartDto {
  return { sportEventId: 'event-2', startingSlotId: '00000000-0000-4000-8000-000000000003', label: 'PGA Championship', startsAt: '2099-05-14T12:00:00.000Z', isCurrent: false, ...overrides };
}

/** The contest's own start, which it already has. */
export const CURRENT_START = contestStart({ sportEventId: 'event-1', startingSlotId: '00000000-0000-4000-8000-000000000001', label: 'The Masters', startsAt: '2099-04-09T12:00:00.000Z', isCurrent: true });


/** A six-round basketball tournament, not started unless told otherwise. */
export function basketballEvent(overrides: Partial<SportEventDto> = {}) {
  return buildSportEvent({ sport: 'BASKETBALL', name: 'March Madness', venue: null, roundCount: 6, tierCount: 4, ...overrides });
}

function bracketContest(overrides: Partial<ContestDetailDto> = {}) {
  return buildContest({
    name: 'March Madness Bracket',
    sport: 'BASKETBALL',
    contestFormat: 'PREDICTION',
    contestType: ContestType.BRACKET,
    sportEvents: [buildContestSportEvent({ name: 'March Madness' })],
    ...overrides,
  });
}

export function bracketManagedContest() {
  return buildManagedContest({
    configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1, contestType: ContestType.BRACKET, scoring: BRACKET_SCORING },
  });
}

/** Answers the reads for a bracket contest on that tournament. */
export function primeBracketMocks({ contest = bracketContest(), event = basketballEvent() } = {}) {
  primeMocks({ contest, event, managedContest: bracketManagedContest() });
  // The tournament's rounds are named by their slots.
  manageContestMocks.listEventRounds.mockResolvedValue(eventRoundsResponse(event.id, TOURNAMENT_ROUND_SLOTS));
}
