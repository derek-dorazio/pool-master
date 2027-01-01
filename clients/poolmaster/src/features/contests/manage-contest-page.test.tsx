import { enumLabel } from '@poolmaster/contract/display-strings';
import { PlanFeature, ContestType } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, Outlet } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContestDetailDto, ContestExpansionResponse, ContestManagementDetailDto, ContestStartDto, SportEventDto } from '@/lib/api';
import { SCORING_BOUNDS, tieredChoices } from '@/test/rules-bounds';
import { bindApiMocks } from '@/test/msw-api';
import { Toaster } from '@/features/shared/ui';
import { AuthProvider } from '@/features/auth/auth-provider';
import { ShellNavigation } from '@/features/app-shell/navigation/shell-navigation';
import {
  apiSuccess,
  buildCurrentUser,
  buildLeague,
  buildLeagueMembership,
  getLeagueByCodeData,
} from '@/features/leagues/test/fixtures';
import { buildPlanEntitlements } from '@/features/plans/test/fixtures';
import { CommissionerRouteGuard, MemberRouteGuard } from '@/routes/route-guards';
import { EditContestPage } from './edit-contest-page';
import { ManageContestPage } from './manage-contest-page';
import {
  buildContest,
  buildContestSportEvent,
  buildManagedContest,
  buildSelectionState,
  buildSportEvent,
  buildTier,
} from './test/contest-admin-fixtures';
import { contestStatusFixture } from './test/contest-status-fixture';
import { eventRoundsResponse, TOURNAMENT_ROUND_SLOTS } from './test/round-slots';

/** The scoring each fixture contest's configuration carries, typed by its contest type (#3379). */
const GOLF_SCORING = { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } } as const;
const BRACKET_SCORING = { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } } as const;
const SQUARES_SCORING = { scoringDefinition: 'SQUARES_PERIOD_WIN' } as const;

const deleteContestMock = vi.fn();
const expandContestMock = vi.fn();
const getContestExpansionMock = vi.fn();
const grantContestExpansionMock = vi.fn();
const getContestConfigurationMock = vi.fn();
const getCurrentUserMock = vi.fn();
const getEventMock = vi.fn();
const previewRosterPicksMock = vi.fn();
const getLeagueByCodeMock = vi.fn();
const getSelectionStateMock = vi.fn();
const listEventRoundsMock = vi.fn();
const runContestDrawMock = vi.fn();
const setContestCoverageMock = vi.fn();
const listContestStartsMock = vi.fn();
const getContestMock = vi.fn();
const getContestStatusMock = vi.fn();
const listLeagueSquadsMock = vi.fn();
const openContestMock = vi.fn();
const refreshTokenMock = vi.fn();
const updateContestConfigurationMock = vi.fn();

bindApiMocks({
  deleteContest: deleteContestMock,
  expandContest: expandContestMock,
  getContestExpansion: getContestExpansionMock,
  grantContestExpansion: grantContestExpansionMock,
  getContestConfiguration: getContestConfigurationMock,
  getEvent: getEventMock,
  getUser: getCurrentUserMock,
  getLeagueByCode: getLeagueByCodeMock,
  getSelectionState: getSelectionStateMock,
  listEventRounds: listEventRoundsMock,
  runContestDraw: runContestDrawMock,
  setContestCoverage: setContestCoverageMock,
  listContestStarts: listContestStartsMock,
  getContest: getContestMock,
  getContestStatus: getContestStatusMock,
  listLeagueSquads: listLeagueSquadsMock,
  openContest: openContestMock,
  previewRosterPicks: previewRosterPicksMock,
  refreshToken: refreshTokenMock,
  updateContestConfiguration: updateContestConfigurationMock,
});

function renderAt(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<MemberRouteGuard />}>
              <Route element={<CommissionerRouteGuard />} path="/league/:leagueCode/admin">
                <Route element={<><ShellNavigation /><Outlet /></>}>
                  <Route element={<div data-testid="contests-list-destination" />} path="contests" />
                  <Route element={<ManageContestPage />} path="contests/:contestId" />
                  <Route element={<EditContestPage />} path="contests/:contestId/edit" />
                </Route>
              </Route>
            </Route>
          </Routes>
          <Toaster />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

/** A Free contest's entries: 12 of its plan's 20, with the Free price list's bands on offer. */
function buildExpansion(overrides: Partial<ContestExpansionResponse> = {}): ContestExpansionResponse {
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

function primeMocks({
  contest = buildContest(),
  event = buildSportEvent(),
  managedContest = buildManagedContest(),
  features = Object.values(PlanFeature),
  expansion = buildExpansion(),
  isRootAdmin = false,
}: {
  features?: PlanFeature[];
  expansion?: ContestExpansionResponse;
  isRootAdmin?: boolean;
  contest?: ContestDetailDto;
  event?: SportEventDto;
  managedContest?: ContestManagementDetailDto;
} = {}) {
  getCurrentUserMock.mockResolvedValue(apiSuccess({ user: buildCurrentUser({ isRootAdmin }) }));
  refreshTokenMock.mockResolvedValue({ data: null });
  getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(
    buildLeague({ planEntitlements: buildPlanEntitlements({ features }) }),
    { membership: buildLeagueMembership() },
  )));
  getContestMock.mockResolvedValue(apiSuccess({ contest }));
  getContestStatusMock.mockResolvedValue(apiSuccess(contestStatusFixture(contest)));
  getContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: managedContest }));
  getEventMock.mockResolvedValue(apiSuccess({ event }));
  getContestExpansionMock.mockResolvedValue(apiSuccess(expansion));
}

afterEach(() => {
  for (const mock of [
    deleteContestMock, expandContestMock, getContestExpansionMock, grantContestExpansionMock, getContestConfigurationMock, getCurrentUserMock, getEventMock, getLeagueByCodeMock,
    getSelectionStateMock, listEventRoundsMock, runContestDrawMock, setContestCoverageMock, listContestStartsMock,
    getContestMock, getContestStatusMock, listLeagueSquadsMock, openContestMock, previewRosterPicksMock, refreshTokenMock,
    updateContestConfigurationMock,
  ]) {
    mock.mockReset();
  }
});

describe('Commissioner tools › Contests › one contest', () => {
  it('leads a contest not yet open with its readiness checks and Open to league, then its settings as rows', async () => {
    primeMocks();

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const card = within(await screen.findByTestId('contest-status-card'));
    expect(card.getByText('Ready to open to the league')).toBeInTheDocument();
    expect(card.getByTestId('contest-readiness-field')).toHaveTextContent('89 golfers in 6 tiers');
    expect(card.getByTestId('contest-readiness-can-open')).toHaveAttribute('data-met', 'true');
    expect(card.getByTestId('contest-open-to-league')).toBeInTheDocument();
    expect(card.getByRole('button', { name: 'Preview contest entry' })).toBeEnabled();

    expect(screen.getByTestId('manage-contest-format')).toHaveTextContent('Tiered');
    expect(screen.getByTestId('manage-contest-rules')).toHaveTextContent('Pick 1 golfer from each of 6 tiers. The best 4 scores count.');
    expect(screen.getByTestId('manage-contest-entries-per-team')).toHaveTextContent('1');
    expect(screen.getByTestId('manage-contest-event-row')).toHaveTextContent('The Masters · Augusta National');
    expect(screen.getByTestId('manage-contest-edit')).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/contest-1/edit');
    expect(screen.getByTestId('contest-delete')).toHaveTextContent('Delete contest');
  });

  it('says when entries close in days on a contest ready to open, counted from when the API answered', async () => {
    const contest = buildContest({ locksAt: '2026-04-09T12:00:00.000Z' });
    primeMocks({ contest });
    getContestStatusMock.mockResolvedValue(apiSuccess(contestStatusFixture(contest, { answeredAt: '2026-04-03T12:00:00.000Z' })));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-readiness-can-open')).toHaveTextContent('Entries close in 6 days');
  });

  it.each([
    ['how long until entries close while the API says it takes entries', { locksAt: '2026-04-06T02:30:00.000Z', entriesOpen: true }, '2d 14h'],
    ['Closed once the API says it takes none, whatever the time left', { locksAt: '2026-04-06T02:30:00.000Z', entriesOpen: false }, 'Closed'],
    ['Not scheduled while it has no lock', { locksAt: null, entriesOpen: false }, 'Not scheduled'],
  ])('shows an open contest %s', async (_what, times, shown) => {
    const contest = buildContest({ status: 'OPEN', ...times });
    primeMocks({ contest });
    getContestStatusMock.mockResolvedValue(apiSuccess(contestStatusFixture(contest, { answeredAt: '2026-04-03T12:00:00.000Z' })));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await within(await screen.findByTestId('contest-stat-until-close')).findByText(shown)).toBeInTheDocument();
  });

  it('offers Edit on a contest\'s rules only when the API says they can still change, showing them as Locked otherwise', async () => {
    primeMocks({ managedContest: buildManagedContest({ canEditRules: false }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('manage-contest-locked')).toHaveTextContent('Locked');
    expect(screen.queryByTestId('manage-contest-edit')).not.toBeInTheDocument();
  });

  it('previews a contest not yet open as an entry in a dialog from its saved rules, staying on the page, and Close returns to it', async () => {
    primeMocks();
    previewRosterPicksMock.mockResolvedValue(apiSuccess({
      sportEventId: 'event-1', contestType: 'TIERED', rosterSize: 6, selectionGroups: [], pickCount: 0, isComplete: false, lineupSummary: null,
    }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const card = within(await screen.findByTestId('contest-status-card'));
    // Members cannot see a contest that is not open, so the preview never links to their page.
    expect(card.queryByRole('link', { name: /preview/i })).not.toBeInTheDocument();
    fireEvent.click(card.getByRole('button', { name: 'Preview contest entry' }));

    const dialog = within(await screen.findByTestId('pick-preview-dialog'));
    expect(dialog.getByTestId('pick-preview-ribbon')).toBeInTheDocument();
    await waitFor(() => expect(previewRosterPicksMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1' },
      body: expect.objectContaining({
        sportEventId: 'event-1',
        rules: { contestType: 'TIERED', picksPerTier: 1, countedScores: 4 },
        sportEventParticipantIds: [],
      }) as unknown,
    })));
    expect(screen.getByTestId('manage-contest-page')).toBeInTheDocument();

    fireEvent.click(dialog.getByRole('button', { name: 'Close' }));

    await waitFor(() => expect(screen.queryByTestId('pick-preview-dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('manage-contest-page')).toBeInTheDocument();
    expect(updateContestConfigurationMock).not.toHaveBeenCalled();
  });

  it('keeps Preview contest entry off, with why behind a (?), for a set-up random draw, which has no picks page', async () => {
    primeMocks({
      contest: buildContest({ contestType: ContestType.RANDOM_DRAW, membersPick: false }),
      managedContest: buildManagedContest({
        configuration: {
          id: 'config-contest-1',
          contestId: 'contest-1',
          maxEntriesPerSquad: 1,
          contestType: ContestType.RANDOM_DRAW,
          picksPerEntry: 3,
          countedScores: 2,
          scoring: GOLF_SCORING,
        },
      }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const card = within(await screen.findByTestId('contest-status-card'));
    expect(card.getByRole('button', { name: 'Preview contest entry' })).toBeDisabled();
    expect(card.getByTestId('pick-preview-unavailable')).toBeInTheDocument();
    expect(previewRosterPicksMock).not.toHaveBeenCalled();
  });

  it.each([
    ['the contest in Set up', '/league/BIGDAWGS/admin/contests/contest-1'],
    ['Edit contest', '/league/BIGDAWGS/admin/contests/contest-1/edit'],
  ])('keeps Preview contest entry off on %s with the reason the API gives, though its rules are ready to preview', async (_page, path) => {
    primeMocks({ managedContest: buildManagedContest({ previewRefusal: 'PICKS_NOT_TIERED' }) });

    renderAt(path);

    expect(await screen.findByRole('button', { name: 'Preview contest entry' })).toBeDisabled();
    fireEvent.click(screen.getByTestId('pick-preview-unavailable'));
    expect(await screen.findByTestId('pick-preview-unavailable-callout')).toHaveTextContent('You can preview the picks once every tier is filled.');
    expect(previewRosterPicksMock).not.toHaveBeenCalled();
  });

  it('lists the event\'s tiers in the order the API sends them, Tier 1 on top, each with its golfer count', async () => {
    primeMocks({
      managedContest: buildManagedContest({ sportEvents: [{ sportEventId: 'event-1', effectiveTiers: [buildTier(1, 8), buildTier(2, 1), buildTier(3, 14)], tieredRosterChoices: tieredChoices(3, 1) }] }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const tiers = within(await screen.findByTestId('contest-tiers'));
    const rows = tiers.getAllByTestId(/^contest-tier-\d$/);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual(['contest-tier-1', 'contest-tier-2', 'contest-tier-3']);
    expect(rows[0]).toHaveTextContent('Tier 1');
    expect(rows[0]).toHaveTextContent('8 golfers');
    expect(rows[1]).toHaveTextContent('1 golfer');
  });

  it('says a contest is not ready to open in the API\'s own words when the API says its field has not loaded', async () => {
    primeMocks({ managedContest: buildManagedContest({ openBlockedBy: 'FIELD_NOT_LOADED' }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByText('Not ready to open yet')).toBeInTheDocument();
    expect(screen.getByTestId('contest-readiness-can-open')).toHaveTextContent('Waiting for the field');
    expect(screen.queryByTestId('contest-readiness-field')).not.toBeInTheDocument();
  });

  it('says a contest is not ready to open when the API says its cutoff has passed', async () => {
    primeMocks({ managedContest: buildManagedContest({ openBlockedBy: 'EVENT_STARTED' }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByText('Not ready to open yet')).toBeInTheDocument();
    expect(screen.getByTestId('contest-readiness-can-open')).toHaveAttribute('data-met', 'false');
    expect(screen.getByTestId('contest-readiness-can-open')).toHaveTextContent('Already started');
    // The missing check leads the list, ahead of the ones already met.
    const checks = within(screen.getByTestId('contest-readiness-checks')).getAllByRole('listitem');
    expect(checks[0]).toHaveAttribute('data-testid', 'contest-readiness-can-open');
    expect(checks.slice(1).every((check) => check.getAttribute('data-met') === 'true')).toBe(true);
  });

  it('deletes a contest only after the confirm, then returns to the contest list', async () => {
    primeMocks();
    deleteContestMock.mockResolvedValue({ data: undefined });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByTestId('contest-delete'));
    expect(await screen.findByTestId('contest-delete-dialog')).toBeInTheDocument();
    expect(deleteContestMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('contest-delete-confirm'));

    await waitFor(() => expect(deleteContestMock).toHaveBeenCalledWith(
      expect.objectContaining({ path: { contestId: 'contest-1' } }),
    ));
    expect(await screen.findByTestId('contests-list-destination')).toBeInTheDocument();
  });

  it('keeps the delete dialog open with a message when the delete is refused', async () => {
    primeMocks();
    deleteContestMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR' } }, status: 500 });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByTestId('contest-delete'));
    fireEvent.click(await screen.findByTestId('contest-delete-confirm'));

    expect(await screen.findByTestId('contest-delete-dialog-error')).toHaveTextContent('We could not delete that contest. Please try again.');
    expect(screen.queryByTestId('contests-list-destination')).not.toBeInTheDocument();
  });

  it('opens the contest only after the confirm, then shows its settings locked with no Edit or Delete', async () => {
    primeMocks();
    openContestMock.mockResolvedValue(apiSuccess({ contest: buildManagedContest({ status: 'OPEN' }) }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByTestId('contest-open-to-league'));
    expect(await screen.findByTestId('contest-open-to-league-dialog')).toBeInTheDocument();
    expect(openContestMock).not.toHaveBeenCalled();

    getContestMock.mockResolvedValue(apiSuccess({ contest: buildContest({ status: 'OPEN' }) }));
    getContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: buildManagedContest({ status: 'OPEN' }) }));
    await waitFor(() => expect(screen.getByTestId('contest-open-to-league-confirm')).toBeEnabled());
    fireEvent.click(screen.getByTestId('contest-open-to-league-confirm'));

    await waitFor(() => expect(openContestMock).toHaveBeenCalledWith(
      expect.objectContaining({ path: { id: 'league-1', contestId: 'contest-1' } }),
    ));
    expect(await screen.findByTestId('manage-contest-locked')).toHaveTextContent('Locked');
    expect(screen.queryByTestId('manage-contest-edit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-delete')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-open-to-league')).not.toBeInTheDocument();
  });

  it('shows the event-started copy in the open dialog when opening is refused for that reason', async () => {
    primeMocks();
    openContestMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_EVENT_ALREADY_STARTED', kind: 'CONFLICT', message: 'server sentence' } },
      status: 409,
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByTestId('contest-open-to-league'));
    await waitFor(() => expect(screen.getByTestId('contest-open-to-league-confirm')).toBeEnabled());
    fireEvent.click(screen.getByTestId('contest-open-to-league-confirm'));

    expect(await screen.findByTestId('contest-open-to-league-dialog-error')).toHaveTextContent(/already started/);
  });

  it('says in the same words as Create contest when opening is refused because the budget roster cannot be filled', async () => {
    primeMocks();
    openContestMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_BUDGET_UNFILLABLE', kind: 'CONFLICT', message: 'server sentence' } },
      status: 409,
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByTestId('contest-open-to-league'));
    await waitFor(() => expect(screen.getByTestId('contest-open-to-league-confirm')).toBeEnabled());
    fireEvent.click(screen.getByTestId('contest-open-to-league-confirm'));

    expect(await screen.findByTestId('contest-open-to-league-dialog-error')).toHaveTextContent(
      'Even the cheapest picks for every place cost more than the salary cap, so nobody could enter. Pick fewer per entry.',
    );
  });

  it('names the teams an open contest is still waiting on and how many, and leaves how many have entered to the contest\'s own page', async () => {
    primeMocks({
      contest: buildContest({ status: 'OPEN' }),
      managedContest: buildManagedContest({
        status: 'OPEN',
        squadsYetToEnter: [
          { squadId: 'team-2', name: 'Started Sharks', hasUnsubmittedEntry: true },
          { squadId: 'team-3', name: 'Absent Ants', hasUnsubmittedEntry: false },
        ],
      }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByText('Members can enter now')).toBeInTheDocument();
    expect(screen.queryByText(/have entered/)).not.toBeInTheDocument();
    // Who to chase, as the API names them (#3437): a team that started an entry says so.
    expect(screen.getByTestId('contest-yet-to-enter')).toHaveTextContent('Yet to enter: Started Sharks (started) and Absent Ants');
    expect(screen.queryByTestId('contest-stat-entries')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-stat-teams-to-go')).toHaveTextContent('2');
    expect(screen.getByRole('link', { name: 'View in league' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-1');
    expect(screen.queryByTestId('manage-contest-danger-zone')).not.toBeInTheDocument();
  });

  it('tells the commissioner entries close at the contest\'s lock the API sends, never its first game\'s start', async () => {
    primeMocks({
      contest: buildContest({ status: 'OPEN', startsAt: '2099-04-09T12:40:00.000Z', locksAt: '2099-04-08T12:00:00.000Z' }),
      managedContest: buildManagedContest({ status: 'OPEN' }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByTestId('contest-status-card-help'));
    expect(screen.getByTestId('contest-status-card-help-callout')).toHaveTextContent('Entries close 4/8/2099, 8:00 AM EDT');
    expect(screen.getByTestId('contest-status-card-help-callout')).not.toHaveTextContent('8:40');
  });

  it.each([
    ['no team has started an entry', false],
    ['the only entry is started and not submitted', true],
  ])('warns the commissioner that nobody has entered, with when entries close, while %s', async (_label, hasUnsubmittedEntry) => {
    primeMocks({
      contest: buildContest({ status: 'OPEN', startsAt: '2099-04-09T12:40:00.000Z', locksAt: '2099-04-08T12:00:00.000Z' }),
      managedContest: buildManagedContest({
        status: 'OPEN',
        nobodyHasEntered: true,
        squadsYetToEnter: [{ squadId: 'team-2', name: 'Started Sharks', hasUnsubmittedEntry }],
      }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const notice = await screen.findByTestId('contest-nobody-has-entered');
    expect(notice).toHaveTextContent('Nobody has entered yet. Entries close 4/8/2099, 8:00 AM EDT.');
    // Right above the teams to chase.
    expect(notice.compareDocumentPosition(screen.getByTestId('contest-yet-to-enter'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('says only that nobody has entered while the contest has no closing time yet', async () => {
    primeMocks({
      contest: buildContest({ status: 'OPEN', locksAt: null }),
      managedContest: buildManagedContest({ status: 'OPEN', nobodyHasEntered: true }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-nobody-has-entered')).toHaveTextContent(/^Nobody has entered yet\.$/);
  });

  it('drops the nobody-has-entered warning once the API says an entry is in, even with teams still to enter', async () => {
    primeMocks({
      contest: buildContest({ status: 'OPEN' }),
      managedContest: buildManagedContest({
        status: 'OPEN',
        nobodyHasEntered: false,
        squadsYetToEnter: [{ squadId: 'team-3', name: 'Absent Ants', hasUnsubmittedEntry: false }],
      }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-yet-to-enter')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-nobody-has-entered')).not.toBeInTheDocument();
  });

  it.each([
    ['live', 'ACTIVE', 'Full leaderboard'],
    ['final', 'COMPLETED', 'See the results'],
  ] as const)('links a %s contest to its contest page, which shows its leaderboard', async (_label, status, linkName) => {
    primeMocks({ contest: buildContest({ status }), managedContest: buildManagedContest({ status }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByRole('link', { name: linkName })).toHaveAttribute(
      'href',
      '/league/BIGDAWGS/contests/contest-1',
    );
    expect(screen.getByTestId('manage-contest-locked')).toBeInTheDocument();
  });

  it('says the contest is not in the league when the contest read answers CONTEST_NOT_FOUND', async () => {
    primeMocks();
    getContestMock.mockResolvedValue({ error: { error: { code: 'CONTEST_NOT_FOUND', kind: 'NOT_FOUND', message: 'Contest not found' } } });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('manage-contest-not-found')).toHaveTextContent("This contest isn't in this league");
  });

  it('says the contest is not in the league when it belongs to another league', async () => {
    primeMocks();
    getContestMock.mockResolvedValue(apiSuccess({ contest: buildContest({ leagueId: 'league-elsewhere' }) }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('manage-contest-not-found')).toHaveTextContent("This contest isn't in this league");
  });

  it('reads the one contest by id, never the league\'s contest list', async () => {
    primeMocks();

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-open-to-league')).toBeInTheDocument();
    expect(getContestMock).toHaveBeenCalledWith(expect.objectContaining({ path: { contestId: 'contest-1' } }));
  });
});

describe('Commissioner tools › Contests › one contest › lifecycle', () => {
  it.each([
    ['DRAFT', 0, 'Set up'],
    ['OPEN', 1, 'Open'],
    ['ACTIVE', 2, 'Live'],
    ['COMPLETED', 3, 'Final'],
  ] as const)('shows a %s contest at stage %i, "%s", on the panel\'s track and in the header\'s badge alike', async (status, index, label) => {
    primeMocks({
      contest: buildContest({ status }),
      managedContest: buildManagedContest({ status }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const current = await screen.findByTestId(`contest-stage-track-${String(index)}`);
    expect(current).toHaveAttribute('aria-current', 'step');
    expect(current).toHaveTextContent(label);
    expect(screen.getByTestId('manage-contest-stage')).toHaveTextContent(label);
    for (const earlier of [0, 1, 2, 3].filter((stage) => stage < index)) {
      expect(screen.getByTestId(`contest-stage-track-${String(earlier)}`)).toHaveAttribute('data-state', 'done');
    }
  });

  it('gives a live contest\'s panel no entry counts and a plain leaderboard link, not a gold one', async () => {
    primeMocks({
      contest: buildContest({ status: 'ACTIVE' }),
      managedContest: buildManagedContest({ status: 'ACTIVE' }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-status-leaderboard')).not.toHaveClass('bg-primary');
    expect(screen.queryByTestId('contest-stat-entries')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-stat-teams')).not.toBeInTheDocument();
  });
});

describe('Commissioner tools › Contests › one contest › Entries', () => {
  it('says the entries could not load, in red with Try again, and reads them again on Try again', async () => {
    primeMocks();
    const loaded: unknown = await getContestExpansionMock();
    getContestExpansionMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const error = await screen.findByTestId('contest-expansion-error');
    getContestExpansionMock.mockResolvedValue(loaded);
    fireEvent.click(within(error).getByRole('button', { name: 'Try again' }));

    expect(await screen.findByTestId('contest-expansion-entries')).toHaveTextContent('12 of 20');
  });

  it('shows the entries against the cap and each larger size with its price, free while payments are off', async () => {
    primeMocks();

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-expansion-entries')).toHaveTextContent('12 of 20');
    expect(screen.getByTestId('contest-expansion-offer-50')).toHaveTextContent('Up to 50');
    expect(screen.getByTestId('contest-expansion-offer-50')).toHaveTextContent('$10, free while payments are off');
    expect(screen.getByTestId('contest-expansion-offer-100')).toHaveTextContent('$20, free while payments are off');
    expect(screen.queryByTestId('contest-expansion-full')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-expansion-grant')).not.toBeInTheDocument();
  });

  it('expands a full contest to the size chosen and then shows the new cap', async () => {
    primeMocks({ expansion: buildExpansion({ entryCount: 20 }) });
    const expanded = buildExpansion({
      entriesPerContest: 50,
      entryCount: 20,
      expandedTo: 50,
      offers: [{ entriesPerContest: 100, priceCents: 1000 }],
    });
    expandContestMock.mockResolvedValue(apiSuccess(expanded));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-expansion-full')).toHaveTextContent('This contest is full at 20 entries.');
    getContestExpansionMock.mockResolvedValue(apiSuccess(expanded));
    fireEvent.click(screen.getByTestId('contest-expansion-expand-50'));

    await waitFor(() => expect(expandContestMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1', contestId: 'contest-1' },
      body: { entriesPerContest: 50 },
    })));
    expect(await screen.findByTestId('contest-expansion-expanded-to')).toHaveTextContent('50 entries');
    expect(screen.getByTestId('app-toast')).toHaveTextContent('Contest expanded to 50 entries');
    expect(screen.getByTestId('contest-expansion-entries')).toHaveTextContent('20 of 50');
    expect(screen.queryByTestId('contest-expansion-full')).not.toBeInTheDocument();
  });

  it('keeps Expand off and says paying is not available yet while payments are on', async () => {
    primeMocks({ expansion: buildExpansion({ paymentsEnabled: true }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('contest-expansion-offer-50')).toHaveTextContent('$10');
    expect(screen.getByTestId('contest-expansion-offer-50')).not.toHaveTextContent('free while payments are off');
    expect(screen.getByTestId('contest-expansion-expand-50')).toBeDisabled();
    expect(screen.getByTestId('contest-expansion-checkout-unavailable')).toHaveTextContent('Paying for an expansion isn\'t available yet.');
  });

  it('shows the reason when an expansion is refused', async () => {
    primeMocks();
    expandContestMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_EXPANSION_CLOSED', kind: 'CONFLICT', message: 'server sentence' } },
      status: 409,
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByTestId('contest-expansion-expand-50'));

    expect(await screen.findByTestId('contest-expansion-expand-error')).toHaveTextContent('can no longer be expanded');
  });

  it('lets a root admin give any size free with a reason, and sends nothing until both are filled', async () => {
    primeMocks({ isRootAdmin: true });
    grantContestExpansionMock.mockResolvedValue(apiSuccess(buildExpansion({ entriesPerContest: 75, expandedTo: 75 })));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    await screen.findByTestId('contest-expansion-grant');
    fireEvent.change(screen.getByTestId('contest-expansion-grant-entries'), { target: { value: '75' } });
    expect(screen.getByTestId('contest-expansion-grant-submit')).toBeDisabled();
    fireEvent.change(screen.getByTestId('contest-expansion-grant-reason'), { target: { value: 'Charity pool' } });
    fireEvent.click(screen.getByTestId('contest-expansion-grant-submit'));

    await waitFor(() => expect(grantContestExpansionMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1', contestId: 'contest-1' },
      body: { entriesPerContest: 75, reason: 'Charity pool' },
    })));
    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Contest expanded to 75 entries');
    expect(screen.getByTestId('contest-expansion-grant-entries')).toHaveValue(null);
    expect(screen.getByTestId('contest-expansion-grant-reason')).toHaveValue('');
  });
});

describe('Commissioner tools › Contests › one random-draw contest', () => {
  const DRAWN_AT = '2099-04-08T15:00:00.000Z';
  const DRAW_ENTRIES = ['entry-1', 'entry-2'].map((id) => ({ id, userId: `user-of-${id}`, name: id, status: 'DRAFT' as const }));

  function primeDrawMocks(drawnAt: string | null = null, drawOpen = true, nobodyHasEntered = false) {
    primeMocks({
      contest: buildContest({ name: 'Masters Sweepstake', contestType: ContestType.RANDOM_DRAW, membersPick: false, status: 'OPEN', drawnAt }),
      managedContest: buildManagedContest({
        status: 'OPEN',
        nobodyHasEntered,
        configuration: {
          id: 'config-contest-1',
          contestId: 'contest-1',
          maxEntriesPerSquad: 1,
          contestType: ContestType.RANDOM_DRAW,
          picksPerEntry: 3,
          countedScores: 2,
          scoring: GOLF_SCORING,
        },
      }),
    });
    // The room is never drawn here: the card must read the draw from the contest itself.
    // It lists the two entries the draw deals to, both unsubmitted until then.
    getSelectionStateMock.mockResolvedValue(apiSuccess(buildSelectionState({ drawnAt: null, drawOpen, entries: nobodyHasEntered ? [] : DRAW_ENTRIES })));
  }

  it('reads the random-draw rules and offers Run draw for an open contest not yet drawn, when the API says the draw can run', async () => {
    primeDrawMocks();

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByText('2 entries waiting for the draw')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Run draw' })).toBeInTheDocument();
    expect(screen.getByTestId('manage-contest-format')).toHaveTextContent(enumLabel('ContestType', ContestType.RANDOM_DRAW));
    expect(screen.getByTestId('manage-contest-rules')).toHaveTextContent('The draw deals each entry 3 golfers at random. The best 2 scores count.');
    expect(screen.getByTestId('manage-contest-event-row')).toHaveTextContent('Entries close when you run the draw');
  });

  it('offers no Run draw for an open contest not yet drawn when the API says the draw cannot run now', async () => {
    primeDrawMocks(null, false);

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByText('2 entries waiting for the draw')).toBeInTheDocument();
    // Let the room's answer land, so the button is missing because of `drawOpen`, not because it is still loading.
    await waitFor(() => expect(getSelectionStateMock).toHaveBeenCalled());
    await act(() => new Promise((resolve) => { setTimeout(resolve, 0); }));
    expect(screen.getByTestId('contest-view-in-league')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run draw' })).not.toBeInTheDocument();
  });

  it('warns that nobody has entered an open draw no team has joined, and not one that teams have', async () => {
    primeDrawMocks(null, false, true);
    const { unmount } = renderAt('/league/BIGDAWGS/admin/contests/contest-1');
    expect(await screen.findByTestId('contest-nobody-has-entered')).toHaveTextContent('Nobody has entered yet.');
    unmount();

    primeDrawMocks();
    renderAt('/league/BIGDAWGS/admin/contests/contest-1');
    expect(await screen.findByText('2 entries waiting for the draw')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-nobody-has-entered')).not.toBeInTheDocument();
  });

  it('runs the draw only after a confirm that says it is final and closes entries, then shows when it ran', async () => {
    primeDrawMocks();
    runContestDrawMock.mockResolvedValue(apiSuccess(buildSelectionState({ drawnAt: DRAWN_AT })));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByRole('button', { name: 'Run draw' }));
    const dialog = within(await screen.findByTestId('contest-run-draw-dialog'));
    expect(dialog.getByText(/deals each of the 2 entries 3 golfers at random/)).toBeInTheDocument();
    expect(dialog.getByText(/It’s final: it can’t be undone or run again. Entries close/)).toBeInTheDocument();
    expect(runContestDrawMock).not.toHaveBeenCalled();

    getContestMock.mockResolvedValue(apiSuccess({ contest: buildContest({
      name: 'Masters Sweepstake', contestType: ContestType.RANDOM_DRAW, membersPick: false, status: 'OPEN', drawnAt: DRAWN_AT,
    }) }));
    fireEvent.click(dialog.getByTestId('contest-run-draw-confirm'));

    await waitFor(() => expect(runContestDrawMock).toHaveBeenCalledWith(
      expect.objectContaining({ path: { contestId: 'contest-1' } }),
    ));
    expect(await screen.findByText('The draw has run')).toBeInTheDocument();
    expect(screen.getByTestId('contest-draw-ran')).toHaveTextContent(/^Drawn.+\d/);
    fireEvent.click(screen.getByTestId('contest-status-card-help'));
    expect(screen.getByTestId('contest-status-card-help-callout')).toHaveTextContent('Every entry has its golfers');
    expect(screen.queryByRole('button', { name: 'Run draw' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-run-draw-dialog')).not.toBeInTheDocument();
  });

  it('keeps the draw dialog open with plain copy when the draw is refused because the field is too small', async () => {
    primeDrawMocks();
    runContestDrawMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_DRAW_FIELD_TOO_SMALL', kind: 'CONFLICT', message: 'server sentence' } },
      status: 409,
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByRole('button', { name: 'Run draw' }));
    fireEvent.click(await screen.findByTestId('contest-run-draw-confirm'));

    expect(await screen.findByTestId('contest-run-draw-error')).toHaveTextContent(
      'The field isn’t big enough to deal every entry its share, so nothing was dealt.',
    );
    expect(screen.getByTestId('contest-run-draw-dialog')).toBeInTheDocument();
  });

  it('shows a drawn contest as drawn, still at Open until the event starts, with entries closed and no Run draw', async () => {
    primeDrawMocks(DRAWN_AT);

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByText('The draw has run')).toBeInTheDocument();
    expect(screen.getByTestId('contest-stage-track-1')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByTestId('manage-contest-stage')).toHaveTextContent('Open');
    fireEvent.click(screen.getByTestId('contest-status-card-help'));
    expect(screen.getByTestId('contest-status-card-help-callout')).toHaveTextContent('Entries are closed');
    expect(screen.queryByRole('button', { name: 'Run draw' })).not.toBeInTheDocument();
  });

  it('offers no way to add or change events, since a random draw deals one event once', async () => {
    primeDrawMocks();

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('manage-contest-event-row')).toHaveTextContent('The Masters');
    expect(screen.queryByTestId('manage-contest-events-edit')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Add events' })).not.toBeInTheDocument();
  });
});

/** A start the API says the contest can move to (#3960): by default the PGA Championship. */
function contestStart(overrides: Partial<ContestStartDto> = {}): ContestStartDto {
  return { sportEventId: 'event-2', startingSlotId: 'slot-event-2', label: 'PGA Championship', startsAt: '2099-05-14T12:00:00.000Z', isCurrent: false, ...overrides };
}

describe('Commissioner tools › Contests › one contest › what it covers', () => {
  it.each([
    ['tiered', ContestType.TIERED, buildManagedContest()],
    ['budget', ContestType.BUDGET_PICK, buildManagedContest({
      configuration: {
        id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1,
        contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4,
        scoring: GOLF_SCORING,
      },
      salaryCap: 50_000,
    })],
    ['bracket', ContestType.BRACKET, buildManagedContest({
      configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1, contestType: ContestType.BRACKET, scoring: BRACKET_SCORING },
    })],
  ] as const)('offers a set-up %s contest\'s event a Change button, since its event can change until it opens', async (_label, contestType, managedContest) => {
    primeMocks({ contest: buildContest({ contestType }), managedContest });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const row = await screen.findByTestId('manage-contest-event-row');
    expect(row).toHaveTextContent('Event');
    expect(within(row).getByTestId('manage-contest-change-event')).toHaveTextContent('Change');
  });

  it('marks a set-up squares contest\'s event Fixed, with no Change, since the API says its event came with its game', async () => {
    primeMocks({
      contest: buildContest({ contestFormat: 'SQUARES', contestType: ContestType.SQUARES }),
      managedContest: buildManagedContest({
        configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1, contestType: ContestType.SQUARES, maxSquaresPerEntry: 10, scoring: SQUARES_SCORING },
        canChangeCoverage: false,
      }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const row = await screen.findByTestId('manage-contest-event-row');
    expect(row).toHaveTextContent('Fixed');
    expect(screen.queryByTestId('manage-contest-change-event')).not.toBeInTheDocument();
  });

  it('changes an open squares contest\'s boxes per team before the draw, sending only the new box limit with the fixed entry limit', async () => {
    const squares = buildManagedContest({
      status: 'OPEN',
      configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1, contestType: ContestType.SQUARES, maxSquaresPerEntry: 10, scoring: SQUARES_SCORING },
      fixedEntryLimit: 1,
      canChangeCoverage: false,
      canChangeBoxLimit: true,
    });
    primeMocks({ contest: buildContest({ contestFormat: 'SQUARES', contestType: ContestType.SQUARES, status: 'OPEN' }), managedContest: squares });
    updateContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: squares }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const row = await screen.findByTestId('manage-contest-box-limit');
    expect(row).toHaveTextContent('10');
    fireEvent.click(within(row).getByTestId('manage-contest-change-box-limit'));
    fireEvent.change(await screen.findByTestId('box-limit-input'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('box-limit-dialog-confirm'));

    await waitFor(() => expect(updateContestConfigurationMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1', contestId: 'contest-1' },
      body: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 5, maxEntriesPerSquad: 1 },
    })));
  });

  it('offers no box limit change once the API says it cannot change, as after the draw', async () => {
    primeMocks({
      contest: buildContest({ contestFormat: 'SQUARES', contestType: ContestType.SQUARES, status: 'OPEN' }),
      managedContest: buildManagedContest({
        status: 'OPEN',
        configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1, contestType: ContestType.SQUARES, maxSquaresPerEntry: 10, scoring: SQUARES_SCORING },
        canChangeBoxLimit: false,
      }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('manage-contest-box-limit')).toHaveTextContent('10');
    expect(screen.queryByTestId('manage-contest-change-box-limit')).not.toBeInTheDocument();
  });

  it('marks a set-up contest\'s event Fixed, with no Change, whenever the API says its coverage cannot change', async () => {
    primeMocks({ managedContest: buildManagedContest({ canChangeCoverage: false }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const row = await screen.findByTestId('manage-contest-event-row');
    expect(row).toHaveTextContent('Fixed');
    expect(screen.queryByTestId('manage-contest-change-event')).not.toBeInTheDocument();
  });

  it('lists the API\'s starts for the contest in its order, the current one shown but not choosable, and sends the chosen slot', async () => {
    primeMocks();
    listContestStartsMock.mockResolvedValue(apiSuccess({
      starts: [
        // The contest's own start, which it already has.
        contestStart({ sportEventId: 'event-1', startingSlotId: 'slot-event-1', label: 'The Masters', startsAt: '2099-04-09T12:00:00.000Z', isCurrent: true }),
        // A later start on the same event: a season played as one event offers each of its weeks.
        contestStart({ sportEventId: 'event-1', startingSlotId: 'slot-week-2', label: 'Week 2', startsAt: '2099-04-16T12:00:00.000Z' }),
        contestStart(),
        // A start whose date is not set yet reads by its name alone.
        contestStart({ startingSlotId: 'slot-week-9', label: 'Week 9', startsAt: null }),
      ],
    }));
    setContestCoverageMock.mockResolvedValue(apiSuccess({ contest: buildManagedContest() }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');
    fireEvent.click(await screen.findByTestId('manage-contest-change-event'));

    const dialog = await screen.findByTestId('contest-change-event-dialog');
    const select = await within(dialog).findByTestId('contest-change-event-select');
    expect(listContestStartsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', contestId: 'contest-1' } }));
    expect(within(select).getAllByRole('option').map((option) => [option.textContent, (option as HTMLOptionElement).disabled])).toEqual([
      ['Choose an event', false],
      [expect.stringMatching(/^The Masters · /), true],
      [expect.stringMatching(/^Week 2 · /), false],
      [expect.stringMatching(/^PGA Championship · /), false],
      ['Week 9', false],
    ]);
    fireEvent.change(select, { target: { value: 'slot-week-2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change event' }));

    await waitFor(() => expect(setContestCoverageMock).toHaveBeenCalledTimes(1));
    expect(setContestCoverageMock.mock.calls[0]?.[0]).toMatchObject({
      path: { id: 'league-1', contestId: 'contest-1' },
      body: { sportEventIds: ['event-1'], startingSlotId: 'slot-week-2' },
    });
    await waitFor(() => expect(screen.queryByTestId('contest-change-event-dialog')).not.toBeInTheDocument());
  });

  it('keeps the dialog open with the reason when the server refuses the change because the contest has opened', async () => {
    primeMocks();
    listContestStartsMock.mockResolvedValue(apiSuccess({ starts: [contestStart()] }));
    setContestCoverageMock.mockResolvedValue({ error: { error: { code: 'CONTEST_EVENTS_LOCKED', kind: 'CONFLICT', message: 'server sentence' } } });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');
    fireEvent.click(await screen.findByTestId('manage-contest-change-event'));
    const dialog = await screen.findByTestId('contest-change-event-dialog');
    const select = await within(dialog).findByTestId('contest-change-event-select');
    fireEvent.change(select, { target: { value: contestStart().startingSlotId } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change event' }));

    expect(await within(dialog).findByText('This contest is open now, so its event can no longer change.')).toBeInTheDocument();
  });

  it('keeps Change event unavailable until an event is chosen, and closes the dialog unchanged on Cancel', async () => {
    primeMocks();
    listContestStartsMock.mockResolvedValue(apiSuccess({ starts: [contestStart()] }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');
    fireEvent.click(await screen.findByTestId('manage-contest-change-event'));
    const dialog = await screen.findByTestId('contest-change-event-dialog');
    await within(dialog).findByTestId('contest-change-event-select');

    expect(within(dialog).getByRole('button', { name: 'Change event' })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByTestId('contest-change-event-dialog')).not.toBeInTheDocument());
    expect(setContestCoverageMock).not.toHaveBeenCalled();
  });

  it('says the starts could not load, offering none to choose, when the contest\'s starts fail to load', async () => {
    primeMocks();
    listContestStartsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'boom' } } });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');
    fireEvent.click(await screen.findByTestId('manage-contest-change-event'));
    const dialog = await screen.findByTestId('contest-change-event-dialog');

    expect(await within(dialog).findByTestId('contest-change-event-events-error')).toBeInTheDocument();
    expect(within(dialog).queryByTestId('contest-change-event-select')).not.toBeInTheDocument();
  });

  it('shows the try-again message and keeps the dialog open when the change fails without an answer from the server', async () => {
    primeMocks();
    listContestStartsMock.mockResolvedValue(apiSuccess({ starts: [contestStart()] }));
    setContestCoverageMock.mockRejectedValue(new TypeError('Failed to fetch'));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');
    fireEvent.click(await screen.findByTestId('manage-contest-change-event'));
    const dialog = await screen.findByTestId('contest-change-event-dialog');
    fireEvent.change(await within(dialog).findByTestId('contest-change-event-select'), { target: { value: contestStart().startingSlotId } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change event' }));

    expect(await within(dialog).findByText('We could not change the event. Please try again.')).toBeInTheDocument();
  });

  it('lists every slot a contest covers in play order, named as the league names it, under Covers, in order', async () => {
    const [round] = buildContest().coveredSlots;
    primeMocks({
      contest: buildContest({
        contestType: ContestType.BRACKET,
        coveredSlots: [
          { ...round, seasonSlotId: 'slot-r16', key: 'ROUND_OF_16', name: null, slotKind: 'ROUND_OF_16' },
          { ...round, seasonSlotId: 'slot-qf', key: 'QUARTERFINAL', name: null, slotKind: 'QUARTERFINAL' },
          { ...round, seasonSlotId: 'slot-final', key: 'FINAL', name: 'Championship Game', slotKind: 'FINAL' },
        ],
      }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const listed = within(await screen.findByRole('region', { name: 'Covers, in order' })).getAllByRole('listitem');
    expect(listed.map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^Round of 16.*1$/),
      expect.stringMatching(/^Quarterfinal.*2$/),
      expect.stringMatching(/^Championship Game.*3$/),
    ]);
  });

  it('lists no separate coverage section for a contest that covers one slot', async () => {
    primeMocks();

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('manage-contest-event-row')).toHaveTextContent('The Masters');
    expect(screen.queryByTestId('manage-contest-slot-list')).not.toBeInTheDocument();
  });

  it('shows a final contest\'s event with no way to change it', async () => {
    primeMocks({
      contest: buildContest({ status: 'COMPLETED' }),
      managedContest: buildManagedContest({ status: 'COMPLETED' }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('manage-contest-event-row')).toHaveTextContent('The Masters');
    expect(screen.queryByTestId('manage-contest-change-event')).not.toBeInTheDocument();
  });
});

describe('Commissioner tools › Contests › one contest › Championships', () => {
  it('shows no cup weight on a contest, open or final, since every contest counts the same toward its cup', async () => {
    for (const status of ['OPEN', 'COMPLETED'] as const) {
      primeMocks({ contest: buildContest({ status }), managedContest: buildManagedContest({ status }) });

      const { unmount } = renderAt('/league/BIGDAWGS/admin/contests/contest-1');

      expect(await screen.findByTestId('manage-contest-page')).toBeInTheDocument();
      expect(screen.queryByTestId('manage-contest-championships')).not.toBeInTheDocument();
      expect(screen.queryByTestId('manage-contest-cup-weight')).not.toBeInTheDocument();
      unmount();
    }
  });
});

describe('Commissioner tools › Contests › one contest › Edit', () => {
  it('saves the name and rules in one request, unlimited entries sent as unlimited, previewing what members will see as they change, then returns to the contest page', async () => {
    primeMocks({
      managedContest: buildManagedContest({
        configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 2, contestType: 'TIERED', picksPerTier: 1, countedScores: 4, scoring: GOLF_SCORING },
      }),
    });
    updateContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: buildManagedContest() }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    expect(await screen.findByTestId('contest-name')).toHaveValue('Masters One-and-Done');
    expect(screen.getByTestId('contest-max-entries')).toHaveValue(2);
    expect(screen.getByTestId('edit-contest-event')).toHaveTextContent('The Masters');
    expect(within(screen.getByTestId('contest-members-will-see')).getByText('Masters One-and-Done')).toBeInTheDocument();
    expect(screen.getByTestId('contest-members-will-see-event')).toHaveTextContent('The Masters');
    const rulesBefore = screen.getByTestId('contest-members-will-see-row-note').textContent;
    fireEvent.change(screen.getByTestId('contest-name'), { target: { value: 'Masters Best Four' } });
    fireEvent.change(screen.getByTestId('contest-tiered-counted-scores'), { target: { value: '3' } });
    fireEvent.click(screen.getByTestId('contest-max-entries-unlimited'));
    expect(within(screen.getByTestId('contest-members-will-see')).getByText('Masters Best Four')).toBeInTheDocument();
    expect(screen.getByTestId('contest-members-will-see-row-note')).not.toHaveTextContent(rulesBefore);
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    await waitFor(() => expect(updateContestConfigurationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { id: 'league-1', contestId: 'contest-1' },
        body: { contestType: 'TIERED', picksPerTier: 1, countedScores: 3, maxEntriesPerSquad: null, name: 'Masters Best Four' },
      }),
    ));
    expect(await screen.findByTestId('manage-contest-page')).toBeInTheDocument();
  });

  it('previews the picks page from the rules as edited, unsaved, beside the form\'s buttons, and saves nothing', async () => {
    primeMocks({
      managedContest: buildManagedContest({
        configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 2, contestType: 'TIERED', picksPerTier: 1, countedScores: 4, scoring: GOLF_SCORING },
      }),
    });
    previewRosterPicksMock.mockResolvedValue(apiSuccess({
      sportEventId: 'event-1', contestType: 'TIERED', rosterSize: 6, selectionGroups: [], pickCount: 0, isComplete: false, lineupSummary: null,
    }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    fireEvent.change(await screen.findByTestId('contest-tiered-counted-scores'), { target: { value: '3' } });
    const preview = screen.getByRole('button', { name: 'Preview contest entry' });
    expect(preview.compareDocumentPosition(screen.getByTestId('edit-contest-save')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(preview);

    expect(await screen.findByTestId('pick-preview-ribbon')).toBeInTheDocument();
    await waitFor(() => expect(previewRosterPicksMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1' },
      body: expect.objectContaining({ rules: { contestType: 'TIERED', picksPerTier: 1, countedScores: 3 }, sportEventParticipantIds: [] }) as unknown,
    })));
    expect(updateContestConfigurationMock).not.toHaveBeenCalled();
  });

  it('edits a budget contest\'s golfers per entry under the event\'s cap, which it shows but does not send', async () => {
    primeMocks({
      contest: buildContest({ contestType: 'BUDGET_PICK' }),
      managedContest: buildManagedContest({
        configuration: {
          id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1,
          contestType: 'BUDGET_PICK', rosterSize: 6, countedScores: 4,
          scoring: GOLF_SCORING,
        },
        salaryCap: 50_000,
      }),
    });
    updateContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: buildManagedContest() }));

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    expect(await screen.findByTestId('contest-budget-roster-size')).toHaveValue(6);
    expect(screen.getByTestId('contest-budget-salary-cap')).toHaveTextContent('$50,000 salary cap');
    fireEvent.change(screen.getByTestId('contest-budget-roster-size'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    await waitFor(() => expect(updateContestConfigurationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { contestType: 'BUDGET_PICK', rosterSize: 5, countedScores: 4, maxEntriesPerSquad: 1, name: 'Masters One-and-Done' },
      }),
    ));
  });

  it('refuses more scores that count than golfers picked, without sending anything', async () => {
    primeMocks();

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    fireEvent.change(await screen.findByTestId('contest-tiered-counted-scores'), { target: { value: '7' } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    expect(await screen.findByText('Scores that count must be between 1 and the 6 golfers picked.')).toBeInTheDocument();
    expect(updateContestConfigurationMock).not.toHaveBeenCalled();
  });

  it('leaves the name as it was when the rules are refused, and says the contest could not be saved', async () => {
    primeMocks();
    updateContestConfigurationMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR' } }, status: 500 });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    fireEvent.change(await screen.findByTestId('contest-name'), { target: { value: 'Masters Best Four' } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    expect(await screen.findByText('We could not save that contest. Please try again.')).toBeInTheDocument();
    expect(updateContestConfigurationMock).toHaveBeenCalled();
  });

  it('says what the API refused when it refuses the place points as rising, instead of a generic failure', async () => {
    primeMocks();
    updateContestConfigurationMock.mockResolvedValue({
      error: { error: { code: 'FST_ERR_VALIDATION', kind: 'INVALID_REQUEST', message: 'A better finishing place cannot score fewer points than a worse one.', details: [{ path: ['scoring', 'settings', 'places'], message: 'A better finishing place cannot score fewer points than a worse one.' }] } },
      status: 400,
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    fireEvent.change(await screen.findByTestId('contest-name'), { target: { value: 'Masters Best Four' } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    expect(await screen.findByText('A better finishing place cannot score fewer points than a worse one.')).toBeInTheDocument();
    expect(screen.queryByText('We could not save that contest. Please try again.')).not.toBeInTheDocument();
  });

  it('goes back to the contest page once the contest is open, since its settings are locked', async () => {
    primeMocks({ contest: buildContest({ status: 'OPEN' }), managedContest: buildManagedContest({ status: 'OPEN' }) });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    expect(await screen.findByTestId('manage-contest-locked')).toBeInTheDocument();
    expect(screen.queryByTestId('edit-contest-page')).not.toBeInTheDocument();
  });
});

/** A six-round basketball tournament, not started unless told otherwise. */
function basketballEvent(overrides: Partial<SportEventDto> = {}) {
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

function bracketManagedContest() {
  return buildManagedContest({
    configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1, contestType: ContestType.BRACKET, scoring: BRACKET_SCORING },
  });
}

function primeBracketMocks({ contest = bracketContest(), event = basketballEvent() } = {}) {
  primeMocks({ contest, event, managedContest: bracketManagedContest() });
  // The tournament's rounds are named by their slots.
  listEventRoundsMock.mockResolvedValue(eventRoundsResponse(event.id, TOURNAMENT_ROUND_SLOTS));
}

describe('Commissioner tools › Contests › one bracket contest', () => {
  it('reads a bracket\'s rules as the whole bracket, with the event\'s start as its close', async () => {
    primeBracketMocks();
    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    await waitFor(() => expect(screen.getByTestId('manage-contest-rules')).toHaveTextContent('Fill in the whole bracket before the first game'));
    expect(screen.getByTestId('contest-readiness-can-open')).toHaveAttribute('data-met', 'true');
    fireEvent.click(screen.getByTestId('contest-status-card-help'));
    expect(screen.getByTestId('contest-status-card-help-callout')).toHaveTextContent('members can enter until entries close, just before the opening tip-off');
  });
});

describe('Commissioner tools › Contests › one bracket contest › Edit', () => {
  it('shows the bracket\'s rules with no round to choose, and saves its entry limit with its own round points unchanged', async () => {
    primeBracketMocks();
    updateContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: bracketManagedContest() }));
    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    expect(await screen.findByTestId('contest-bracket-rules')).toHaveTextContent('Fill in the whole bracket before the first game');
    fireEvent.change(screen.getByTestId('contest-max-entries'), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    await waitFor(() => expect(updateContestConfigurationMock).toHaveBeenCalledWith(expect.objectContaining({
      body: { contestType: 'BRACKET', maxEntriesPerSquad: 2, scoring: BRACKET_SCORING, name: 'March Madness Bracket' },
    })));
  });
});

describe('Commissioner tools › Contests › one pick\'em contest › Edit', () => {
  function primePickEmMocks() {
    const managedContest = buildManagedContest({
      configuration: { id: 'config-1', contestId: 'contest-1', maxEntriesPerSquad: 1, contestType: ContestType.PICK_EM, mode: 'STRAIGHT_UP', rankedTopN: null, scoring: { scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 1, pickBasis: 'AGAINST_THE_SPREAD' } } },
    });
    primeMocks({
      contest: buildContest({ name: 'Week 1 Pick’em', sport: 'BASKETBALL', contestFormat: 'PREDICTION', contestType: ContestType.PICK_EM }),
      event: basketballEvent({ roundCount: 1 }),
      managedContest,
    });
    updateContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: managedContest }));
  }

  it('edits a pick\'em\'s points for a correct pick within the API\'s bounds, reads them in the preview, and sends them with the contest\'s own pick basis', async () => {
    primePickEmMocks();
    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    const points = await screen.findByTestId('contest-scoring-points-per-correct-pick');
    expect(points).toHaveValue(1);
    expect(points).toHaveAttribute('min', String(SCORING_BOUNDS.pointsPerWin.min));
    expect(points).toHaveAttribute('max', String(SCORING_BOUNDS.pointsPerWin.max));
    fireEvent.change(points, { target: { value: '3' } });
    expect(screen.getByTestId('contest-members-will-see-row-note')).toHaveTextContent('A correct pick scores 3 points.');
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    await waitFor(() => expect(updateContestConfigurationMock).toHaveBeenCalledWith(expect.objectContaining({
      body: {
        contestType: 'PICK_EM',
        mode: 'STRAIGHT_UP',
        rankedTopN: null,
        maxEntriesPerSquad: 1,
        scoring: { scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 3, pickBasis: 'AGAINST_THE_SPREAD' } },
        name: 'Week 1 Pick’em',
      },
    })));
  });

  it('refuses points for a correct pick above the API\'s bounds, sending nothing', async () => {
    primePickEmMocks();
    renderAt('/league/BIGDAWGS/admin/contests/contest-1/edit');

    fireEvent.change(await screen.findByTestId('contest-scoring-points-per-correct-pick'), { target: { value: String(SCORING_BOUNDS.pointsPerWin.max + 1) } });
    fireEvent.click(screen.getByTestId('edit-contest-save'));

    expect(await screen.findByText('Points for a correct pick must be a whole number in range.')).toBeInTheDocument();
    expect(updateContestConfigurationMock).not.toHaveBeenCalled();
  });
});
