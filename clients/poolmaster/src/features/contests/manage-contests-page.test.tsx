import { LeagueStatus } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, Outlet } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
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
import { CommissionerRouteGuard, MemberRouteGuard } from '@/routes/route-guards';
import { ManageContestsPage } from './manage-contests-page';
import type { ContestDetailDto, FinishedContestDto, SportEventDto } from '@/lib/api';
import { buildContest, buildFinishedContest, buildManagedContest, buildSportEvent } from './test/contest-admin-fixtures';

const deleteContestMock = vi.fn();
const getContestConfigurationMock = vi.fn();
const getContestMock = vi.fn();
const getCurrentUserMock = vi.fn();
const getEventMock = vi.fn();
const getLeagueByCodeMock = vi.fn();
const listContestFinishedYearsMock = vi.fn();
const listCurrentContestsMock = vi.fn();
const listYearFinishedContestsMock = vi.fn();
const listLeagueSquadsMock = vi.fn();
const openContestMock = vi.fn();
const refreshTokenMock = vi.fn();

bindApiMocks({
  deleteContest: deleteContestMock,
  getContest: getContestMock,
  getContestConfiguration: getContestConfigurationMock,
  getEvent: getEventMock,
  getUser: getCurrentUserMock,
  getLeagueByCode: getLeagueByCodeMock,
  listContestFinishedYears: listContestFinishedYearsMock,
  listCurrentContests: listCurrentContestsMock,
  listYearFinishedContests: listYearFinishedContestsMock,
  listLeagueSquads: listLeagueSquadsMock,
  openContest: openContestMock,
  refreshToken: refreshTokenMock,
});

function renderManageContestsPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });

  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={['/league/BIGDAWGS/admin/contests']}>
          <Routes>
            <Route element={<MemberRouteGuard />}>
              <Route element={<CommissionerRouteGuard />} path="/league/:leagueCode/admin">
                <Route element={<><ShellNavigation /><Outlet /></>}>
                  <Route element={<ManageContestsPage />} path="contests" />
                  <Route element={<div data-testid="manage-contest-destination" />} path="contests/:contestId" />
                </Route>
              </Route>
            </Route>
            <Route element={<div data-testid="league-home-destination" />} path="/league/:leagueCode" />
            <Route element={<div data-testid="welcome-destination" />} path="/welcome" />
            <Route element={<div data-testid="member-contest-destination" />} path="/league/:leagueCode/contests/:contestId/*" />
          </Routes>
          <Toaster />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

const masters = buildSportEvent({ id: 'event-1', name: 'The Masters', startDate: '2099-04-09T12:40:00.000Z' });
const heritage = buildSportEvent({ id: 'event-2', name: 'RBC Heritage', startDate: '2099-04-16T12:00:00.000Z' });
const players = buildSportEvent({ id: 'event-3', name: 'The Players', startDate: '2099-03-12T12:00:00.000Z' });

/** A listed contest on `event`: the contest list carries the event's name and start. */
function onEvent(event: SportEventDto): Pick<ContestDetailDto, 'sportEvents'> {
  return {
    sportEvents: [{ tierSetSeasonSlotId: null, sportEventId: event.id, name: event.name, weekName: null, startDate: event.startDate, endDate: null, status: event.status, participantType: event.participantType, scoringFamily: event.scoringFamily }],
  };
}

function primeCommonMocks({
  isRootAdmin = false,
  leagueActive = true,
  leagueRole = 'COMMISSIONER',
}: {
  isRootAdmin?: boolean;
  leagueActive?: boolean;
  leagueRole?: 'COMMISSIONER' | 'MEMBER';
} = {}) {
  getCurrentUserMock.mockResolvedValue(apiSuccess({ user: buildCurrentUser({ isRootAdmin }) }));
  refreshTokenMock.mockResolvedValue({ data: null });
  getLeagueByCodeMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(
    buildLeague({ status: leagueActive ? LeagueStatus.ACTIVE : LeagueStatus.INACTIVE }),
    // Two active teams; a third, inactive one is not counted (#1165).
    { membership: buildLeagueMembership({ role: leagueRole }), managesLeague: isRootAdmin || leagueRole === 'COMMISSIONER' },
  )));
  listContestFinishedYearsMock.mockResolvedValue(apiSuccess({ years: [] }));
}

/** The server's current contests, and its finished ones by the year they went final in. */
function primeContests(current: ContestDetailDto[], finishedByYear: Record<number, FinishedContestDto[]> = {}) {
  listCurrentContestsMock.mockResolvedValue(apiSuccess({ contests: current, noneInAnyView: current.length === 0 && Object.keys(finishedByYear).length === 0 }));
  listYearFinishedContestsMock.mockImplementation(({ query }: { query: { year: number } }) => Promise.resolve(apiSuccess({ contests: finishedByYear[query.year] ?? [] })));
  listContestFinishedYearsMock.mockResolvedValue(apiSuccess({
    years: Object.keys(finishedByYear).map(Number).sort((left, right) => right - left),
  }));
}

function rowOrder() {
  return within(screen.getByTestId('manage-contests-table'))
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.getAttribute('data-testid'));
}

describe('ManageContestsPage', () => {
  afterEach(() => {
    for (const mock of [deleteContestMock, getContestMock, openContestMock, getContestConfigurationMock, getCurrentUserMock, getEventMock, getLeagueByCodeMock, listContestFinishedYearsMock, listCurrentContestsMock, listLeagueSquadsMock, listYearFinishedContestsMock, refreshTokenMock]) {
      mock.mockReset();
    }
  });

  it('shows each contest with its format, readable status, event and the date its status turns on, no count of entries, and no per-row Manage button', async () => {
    primeCommonMocks();
    primeContests([
        buildContest({ id: 'contest-1', name: 'Masters One-and-Done', status: 'DRAFT', ...onEvent(masters) }),
        buildContest({ id: 'contest-2', name: 'Heritage Tiers', status: 'OPEN', ...onEvent(heritage) }),
      ]);

    renderManageContestsPage();

    const notOpen = within(await screen.findByTestId('manage-contests-row-contest-1'));
    expect(notOpen.getByText('Tiered')).toBeInTheDocument();
    expect(notOpen.getByText('Set up')).toBeInTheDocument();
    expect(await notOpen.findAllByText('The Masters')).toHaveLength(2);
    expect(notOpen.getAllByText(/^Starts/)).toHaveLength(2);
    expect(notOpen.getByRole('link', { name: /Masters One-and-Done/ })).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/contest-1');
    expect(notOpen.queryByRole('link', { name: 'Finish setup' })).not.toBeInTheDocument();

    const open = within(screen.getByTestId('manage-contests-row-contest-2'));
    expect(open.getByText('Open')).toBeInTheDocument();
    expect(await open.findAllByText(/^Entries close/)).toHaveLength(2);
    // How many have entered is on the contest's own page, which lists them.
    expect(screen.queryByRole('columnheader', { name: 'Entries' })).not.toBeInTheDocument();
    expect(open.queryByText(/members/)).not.toBeInTheDocument();
    expect(listLeagueSquadsMock).not.toHaveBeenCalled();
    expect(open.getByRole('link', { name: /Heritage Tiers/ })).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/contest-2');
    expect(open.queryByRole('link', { name: 'Manage' })).not.toBeInTheDocument();
    expect(screen.queryByText(/TIERED|STROKE_PLAY/)).not.toBeInTheDocument();
  });

  it('gives each contest\'s event and date to the lines under its name as well, which a phone shows in place of the Event column', async () => {
    primeCommonMocks();
    primeContests([buildContest({ id: 'contest-1', name: 'Masters One-and-Done', status: 'DRAFT', ...onEvent(masters) })]);

    renderManageContestsPage();

    expect(await screen.findByTestId('manage-contests-table-event-contest-1-folded')).toHaveTextContent(/^The MastersStarts /);
  });

  it('says when a live contest started, not when its entries closed', async () => {
    primeCommonMocks();
    primeContests([buildContest({ id: 'contest-live', status: 'ACTIVE', ...onEvent(players) })]);

    renderManageContestsPage();

    const row = within(await screen.findByTestId('manage-contests-row-contest-live'));
    expect(row.getAllByText(/^Started/)).toHaveLength(2);
    expect(row.queryByText(/^Entries close/)).not.toBeInTheDocument();
  });

  it('lists the contests in the order the API sends them, without re-sorting the rows', async () => {
    primeCommonMocks();
    // Deliberately not in any order the page could work out, so a re-sort would show.
    primeContests([
        buildContest({ id: 'draft-heritage', status: 'DRAFT', ...onEvent(heritage) }),
        buildContest({ id: 'open-heritage', status: 'OPEN', ...onEvent(heritage) }),
        buildContest({ id: 'draft-masters', status: 'DRAFT', ...onEvent(masters) }),
        buildContest({ id: 'live-players', status: 'ACTIVE', ...onEvent(players) }),
      ]);

    renderManageContestsPage();

    await screen.findByTestId('manage-contests-row-open-heritage');
    await waitFor(() => expect(rowOrder()).toEqual([
      'manage-contests-row-draft-heritage',
      'manage-contests-row-open-heritage',
      'manage-contests-row-draft-masters',
      'manage-contests-row-live-players',
    ]));
  });

  it('lists contests from the contest list alone, without reading each contest\'s event', async () => {
    primeCommonMocks();
    primeContests(
      [buildContest({ id: 'draft-heritage', status: 'DRAFT', ...onEvent(heritage) })],
      { 2099: [buildFinishedContest({ contestId: 'final-players' })] },
    );

    renderManageContestsPage();

    expect(await within(await screen.findByTestId('manage-contests-row-draft-heritage')).findAllByText('RBC Heritage')).toHaveLength(2);
    await userEvent.click(screen.getByTestId('manage-contests-filter-history'));
    const finished = within(await screen.findByTestId('manage-contests-row-final-players'));
    expect(finished.getAllByText('PGA Tour')).toHaveLength(2);
    expect(finished.getAllByText(/^Finished/)).toHaveLength(2);
    expect(finished.getByText('12')).toBeInTheDocument();
    expect(getEventMock).not.toHaveBeenCalled();
  });

  it('says a contest with no event yet has none, with no date, and still lists the contest', async () => {
    primeCommonMocks();
    primeContests([buildContest({ id: 'contest-bare', name: 'Bare Pool', sportEvents: [] })]);

    renderManageContestsPage();

    const row = within(await screen.findByTestId('manage-contests-row-contest-bare'));
    expect(row.getAllByText('No event')).toHaveLength(2);
    expect(row.queryByText(/^Starts/)).not.toBeInTheDocument();
    expect(row.getByText('Bare Pool')).toBeInTheDocument();
  });

  it('keeps finished contests under History, one year at a time, asking for a year only once History is chosen', async () => {
    primeCommonMocks();
    primeContests(
      [buildContest({ id: 'contest-open', name: 'Heritage Tiers', status: 'OPEN', ...onEvent(heritage) })],
      { 2099: [buildFinishedContest({ contestId: 'contest-final', name: 'Players Pick 6' })] },
    );

    renderManageContestsPage();

    expect(await screen.findByTestId('manage-contests-row-contest-open')).toBeInTheDocument();
    expect(screen.queryByTestId('manage-contests-row-contest-final')).not.toBeInTheDocument();
    expect(screen.getByTestId('manage-contests-filter-active')).toHaveTextContent(/^Active$/);
    expect(screen.getByTestId('manage-contests-table-row-count')).toHaveTextContent(/^1 contest$/);
    expect(listCurrentContestsMock.mock.calls.map(([options]) => z.object({ query: z.unknown().optional() }).parse(options).query)).toEqual([undefined]);
    expect(listYearFinishedContestsMock).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId('manage-contests-filter-history'));

    expect(await screen.findByTestId('manage-contests-row-contest-final')).toHaveTextContent('Final');
    expect(screen.queryByTestId('manage-contests-row-contest-open')).not.toBeInTheDocument();
    expect(listYearFinishedContestsMock).toHaveBeenCalledWith(expect.objectContaining({ query: { year: 2099 } }));
  });

  it('opens a finished contest from its row, and shows one whose contest is gone with no link and no actions', async () => {
    primeCommonMocks();
    primeContests([], { 2099: [
      buildFinishedContest({ contestId: 'contest-kept', name: 'Kept Pool' }),
      buildFinishedContest({ id: 'saved-row', contestId: null, name: 'Gone Pool' }),
    ] });

    renderManageContestsPage();
    await userEvent.click(await screen.findByTestId('manage-contests-filter-history'));

    const kept = within(await screen.findByTestId('manage-contests-row-contest-kept'));
    expect(kept.getByRole('link', { name: /Kept Pool/ })).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/contest-kept');
    expect(kept.getByTestId('manage-contests-actions-contest-kept')).toBeInTheDocument();
    const gone = within(screen.getByTestId('manage-contests-row-saved-row'));
    expect(gone.getByText('Gone Pool')).toBeInTheDocument();
    expect(gone.queryByRole('link')).not.toBeInTheDocument();
    expect(gone.queryByRole('button')).not.toBeInTheDocument();
  });

  it('opens History on the newest year with finished contests and shows another year when it is picked', async () => {
    primeCommonMocks();
    primeContests([], {
      2098: [buildFinishedContest({ contestId: 'contest-older', name: 'Older Pool' })],
      2099: [buildFinishedContest({ contestId: 'contest-newer', name: 'Newer Pool' })],
    });

    renderManageContestsPage();

    await userEvent.click(await screen.findByTestId('manage-contests-filter-history'));
    const picker = await screen.findByRole('combobox', { name: 'Season' });
    expect(picker).toBe(screen.getByTestId('manage-contests-history-year'));
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['2099', '2098']);
    expect(await screen.findByTestId('manage-contests-row-contest-newer')).toBeInTheDocument();

    fireEvent.change(picker, { target: { value: '2098' } });

    expect(await screen.findByTestId('manage-contests-row-contest-older')).toBeInTheDocument();
    expect(screen.queryByTestId('manage-contests-row-contest-newer')).not.toBeInTheDocument();
  });

  it('puts History\'s season beside History in the list\'s header, before the search, and offers none on Active', async () => {
    primeCommonMocks();
    primeContests(
      [buildContest({ id: 'contest-open', status: 'OPEN', ...onEvent(heritage) })],
      { 2099: [buildFinishedContest({ contestId: 'contest-final' })] },
    );

    renderManageContestsPage();
    await screen.findByTestId('manage-contests-row-contest-open');
    expect(screen.queryByRole('combobox', { name: 'Season' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('manage-contests-filter-history'));
    const season = await screen.findByRole('combobox', { name: 'Season' });

    expect(screen.getByRole('radio', { name: 'History' }).compareDocumentPosition(season) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(season.compareDocumentPosition(screen.getByTestId('manage-contests-search')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says a year\'s finished contests could not be loaded rather than showing none, keeping the views and search above it', async () => {
    primeCommonMocks();
    primeContests([buildContest({ id: 'contest-open', status: 'OPEN', ...onEvent(heritage) })], { 2099: [] });
    listYearFinishedContestsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });

    renderManageContestsPage();

    await userEvent.click(await screen.findByTestId('manage-contests-filter-history'));

    expect(await screen.findByTestId('manage-contests-error')).toHaveTextContent('We couldn\'t load the contests finished in 2099.');
    expect(screen.getByRole('radio', { name: 'Active' })).not.toBeChecked();
    expect(screen.queryByTestId('manage-contests-table-row-count')).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'History' })).toBeChecked();
    expect(screen.getByTestId('manage-contests-search')).toBeInTheDocument();
    expect(screen.queryByTestId('manage-contests-table')).not.toBeInTheDocument();
  });

  it('says no contest has finished yet under History, with no season to pick, for a league with no finished year', async () => {
    primeCommonMocks();
    primeContests([buildContest({ id: 'contest-open', status: 'OPEN', ...onEvent(heritage) })]);

    renderManageContestsPage();
    await userEvent.click(await screen.findByTestId('manage-contests-filter-history'));

    expect(await screen.findByText('No contest has finished yet.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Season' })).not.toBeInTheDocument();
    expect(listYearFinishedContestsMock).not.toHaveBeenCalled();
  });

  it('still lists the current contests when the finished years cannot be read, and says so under History', async () => {
    primeCommonMocks();
    primeContests([buildContest({ id: 'contest-open', status: 'OPEN', ...onEvent(heritage) })]);
    listContestFinishedYearsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });

    renderManageContestsPage();
    expect(await screen.findByTestId('manage-contests-row-contest-open')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('manage-contests-filter-history'));

    expect(await screen.findByTestId('manage-contests-error')).toBeInTheDocument();
    expect(screen.queryByText('No contest has finished yet.')).not.toBeInTheDocument();
  });

  it('keeps what was typed in the search when the list moves from Active to History', async () => {
    primeCommonMocks();
    primeContests(
      [buildContest({ id: 'contest-open', name: 'Heritage Tiers', status: 'OPEN', ...onEvent(heritage) })],
      { 2099: [buildFinishedContest({ contestId: 'contest-final', name: 'Players Pick 6' })] },
    );

    renderManageContestsPage();

    await userEvent.type(await screen.findByTestId('manage-contests-search'), 'Players');
    await userEvent.click(screen.getByTestId('manage-contests-filter-history'));

    expect(await screen.findByTestId('manage-contests-row-contest-final')).toBeInTheDocument();
    expect(screen.getByTestId('manage-contests-search')).toHaveValue('Players');
  });

  it('finds a contest by the name of what it is played on as well as its own name, a Season\'s name for a contest across several events', async () => {
    primeCommonMocks();
    primeContests([
        buildContest({ id: 'contest-1', name: 'Spring Major', ...onEvent(masters) }),
        buildContest({ id: 'contest-2', name: 'Week 1 Pick\'em', ...onEvent(heritage) }),
        buildContest({ id: 'contest-3', name: 'Season Survivor', eventName: { name: '2099-00', weekName: null } }),
      ]);

    renderManageContestsPage();

    expect(await within(await screen.findByTestId('manage-contests-row-contest-1')).findAllByText('The Masters')).toHaveLength(2);
    fireEvent.change(screen.getByTestId('manage-contests-search'), { target: { value: 'masters' } });

    expect(screen.getByTestId('manage-contests-row-contest-1')).toBeInTheDocument();
    expect(screen.queryByTestId('manage-contests-row-contest-2')).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId('manage-contests-search'), { target: { value: '2099-00' } });

    expect(screen.getByTestId('manage-contests-row-contest-3')).toBeInTheDocument();
    expect(screen.queryByTestId('manage-contests-row-contest-1')).not.toBeInTheDocument();
  });

  it('shows every contest, with no pages', async () => {
    primeCommonMocks();
    listCurrentContestsMock.mockResolvedValue(apiSuccess({
      contests: Array.from({ length: 30 }, (_, index) => buildContest({ id: `contest-${index}`, name: `Contest ${index}` })),
    }));

    renderManageContestsPage();

    await screen.findByTestId('manage-contests-row-contest-0');
    expect(screen.getAllByRole('button', { name: /^Actions for Contest/ })).toHaveLength(30);
    expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument();
  });

  it('opens a contest\'s Manage page from a click anywhere on its row', async () => {
    primeCommonMocks();
    primeContests([buildContest({ id: 'contest-1', name: 'Masters One-and-Done', status: 'DRAFT', ...onEvent(masters) })]);

    renderManageContestsPage();
    await userEvent.click(within(await screen.findByTestId('manage-contests-row-contest-1')).getAllByText('The Masters')[0]);

    expect(await screen.findByTestId('manage-contest-destination')).toBeInTheDocument();
  });

  it('opens a contest in setup to the league from its "⋯" once the question has read that nothing holds it back and the commissioner confirms, and says so', async () => {
    primeCommonMocks();
    getContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: buildManagedContest() }));
    primeContests([buildContest({ id: 'contest-1', name: 'Masters One-and-Done', status: 'DRAFT', ...onEvent(masters) })]);
    openContestMock.mockImplementation(() => {
      // From here the API lists it as open, which the list must read again to show.
      primeContests([buildContest({ id: 'contest-1', name: 'Masters One-and-Done', status: 'OPEN', ...onEvent(masters) })]);
      return Promise.resolve(apiSuccess({ contest: buildContest({ id: 'contest-1', status: 'OPEN' }) }));
    });

    renderManageContestsPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Masters One-and-Done' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Open to league' }));
    expect(await screen.findByRole('dialog', { name: 'Open this contest to the league?' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('manage-contests-actions-contest-1-open-confirm')).toBeEnabled());
    expect(openContestMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('manage-contests-actions-contest-1-open-confirm'));

    await waitFor(() => expect(openContestMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', contestId: 'contest-1' } })));
    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Masters One-and-Done is open to the league');
    expect(await within(screen.getByTestId('manage-contests-row-contest-1')).findByText('Open')).toBeInTheDocument();
    expect(screen.queryByTestId('manage-contest-destination')).not.toBeInTheDocument();
  });

  it('deletes a contest in setup from its "⋯" once the commissioner confirms, says so, and stays on the list', async () => {
    primeCommonMocks();
    listCurrentContestsMock
      .mockResolvedValueOnce(apiSuccess({
        contests: [buildContest({ id: 'contest-1', name: 'Masters One-and-Done', status: 'DRAFT', ...onEvent(masters) })],
      }))
      .mockResolvedValue(apiSuccess({ contests: [] }));
    deleteContestMock.mockResolvedValue({ data: undefined });

    renderManageContestsPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Masters One-and-Done' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(await screen.findByRole('dialog', { name: 'Delete this contest?' })).toHaveTextContent('Masters One-and-Done will be removed for good.');
    await userEvent.click(screen.getByRole('button', { name: 'Delete contest' }));

    await waitFor(() => expect(deleteContestMock).toHaveBeenCalledWith(expect.objectContaining({ path: { contestId: 'contest-1' } })));
    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Masters One-and-Done deleted');
    await waitFor(() => expect(screen.queryByTestId('manage-contests-row-contest-1')).not.toBeInTheDocument());
    expect(screen.queryByTestId('manage-contest-destination')).not.toBeInTheDocument();
  });

  it('offers a contest members can see only a way to view it as they do, from its "⋯"', async () => {
    primeCommonMocks();
    primeContests([buildContest({ id: 'contest-2', name: 'Heritage Tiers', status: 'OPEN', ...onEvent(heritage) })]);

    renderManageContestsPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Heritage Tiers' }));

    expect(screen.getAllByRole('menuitem')).toHaveLength(1);
    await userEvent.click(screen.getByRole('menuitem', { name: 'View as members see it' }));
    expect(await screen.findByTestId('member-contest-destination')).toBeInTheDocument();
  });

  it('shows why a delete was refused inside its question, and keeps the contest listed', async () => {
    primeCommonMocks();
    primeContests([buildContest({ id: 'contest-1', name: 'Masters One-and-Done', status: 'DRAFT', ...onEvent(masters) })]);
    deleteContestMock.mockResolvedValue({
      error: { error: { code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE', kind: 'CONFLICT', message: 'Inactive leagues are read-only outside lifecycle actions' } },
    });

    renderManageContestsPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Masters One-and-Done' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete contest' }));

    expect(await screen.findByText('This league is inactive, so it takes no changes until a commissioner activates it again.')).toBeInTheDocument();
    expect(screen.queryByTestId('app-toast')).not.toBeInTheDocument();
    expect(screen.getByTestId('manage-contests-row-contest-1')).toBeInTheDocument();
  });

  it('offers a contest\'s setup actions as the API answers them, not by its status', async () => {
    primeCommonMocks();
    primeContests([buildContest({ id: 'contest-1', name: 'Masters One-and-Done', status: 'DRAFT', canDelete: false, ...onEvent(masters) })]);

    renderManageContestsPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Masters One-and-Done' }));

    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Open to league']);
  });

  it('offers no Open to league on a contest in Set up when the API says it cannot open', async () => {
    primeCommonMocks();
    primeContests([buildContest({ id: 'contest-1', name: 'Masters One-and-Done', status: 'DRAFT', canOpen: false, ...onEvent(masters) })]);

    renderManageContestsPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Masters One-and-Done' }));

    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['View as members see it', 'Delete']);
  });

  it('says an open contest\'s entries close at its lock, not at its first start', async () => {
    primeCommonMocks();
    primeContests([buildContest({ id: 'contest-2', name: 'Heritage Tiers', status: 'OPEN', locksAt: '2099-04-08T12:00:00.000Z', startsAt: '2099-04-11T12:40:00.000Z', ...onEvent(heritage) })]);

    renderManageContestsPage();

    const row = await screen.findByTestId('manage-contests-row-contest-2');
    const closes = await within(row).findAllByText(/^Entries close/);
    for (const line of closes) expect(line).toHaveTextContent(/Apr 8|4\/8/);
    expect(row).not.toHaveTextContent(/Apr 11|4\/11/);
  });

  it('holds Open to league and Delete in an inactive league, each with the API\'s reason, and asks nothing', async () => {
    primeCommonMocks({ leagueActive: false });
    primeContests([buildContest({ id: 'contest-1', name: 'Masters One-and-Done', status: 'DRAFT', ...onEvent(masters) })]);

    renderManageContestsPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Masters One-and-Done' }));

    const reason = 'This league is inactive, so it takes no changes until a commissioner activates it again.';
    for (const action of ['open', 'delete']) {
      const row = screen.getByTestId(`manage-contests-actions-contest-1-${action}`);
      expect(row).toHaveTextContent(reason);
      expect(row).toHaveAttribute('aria-disabled', 'true');
    }
    await userEvent.click(screen.getByTestId('manage-contests-actions-contest-1-delete'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(deleteContestMock).not.toHaveBeenCalled();
  });

  it('sends a member who opens Commissioner tools contests to League Home, without loading the contests', async () => {
    primeCommonMocks({ leagueRole: 'MEMBER' });
    primeContests([]);

    renderManageContestsPage();

    expect(await screen.findByTestId('league-home-destination')).toBeInTheDocument();
    expect(screen.queryByTestId('manage-contests')).not.toBeInTheDocument();
    expect(listCurrentContestsMock).not.toHaveBeenCalled();
  });

  it('lets a root admin who is not a commissioner manage the league\'s contests', async () => {
    primeCommonMocks({ isRootAdmin: true, leagueRole: 'MEMBER' });
    primeContests([]);

    renderManageContestsPage();

    expect(await screen.findByRole('heading', { name: 'No contests yet' })).toBeInTheDocument();
  });

  it('marks Contests as the current tool in the Commissioner tools menu', async () => {
    primeCommonMocks();
    primeContests([]);

    renderManageContestsPage();

    expect(await screen.findByTestId('commissioner-tools-menu-contests')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('commissioner-tools-menu-settings')).not.toHaveAttribute('aria-current');
  });

  it('offers a commissioner of an active league one Create contest, in the page header, when the league has none, beside a way to browse every contest type', async () => {
    primeCommonMocks();
    primeContests([]);

    renderManageContestsPage();

    // The words name the header's Create and carry no second one, and no switch or search controls nothing.
    expect(await screen.findByTestId('manage-contests-empty')).toHaveTextContent('No contests yetCreate the first contest for this league.');
    expect(screen.queryByTestId('manage-contests-filter-history')).not.toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Create contest' })).toHaveLength(1);
    expect(screen.getByTestId('manage-contests-create')).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/new');
    expect(screen.getByTestId('manage-contests-contest-types-link')).toHaveAttribute('href', '/league/BIGDAWGS/admin/contest-types');
  });

  it('keeps the switch, and says only that none are current, in a league whose contests have all finished', async () => {
    primeCommonMocks();
    primeContests([], { 2099: [buildFinishedContest({ contestId: 'contest-final' })] });

    renderManageContestsPage();

    expect(await screen.findByText('No contests are in setup, open or live.')).toBeInTheDocument();
    expect(screen.queryByText('No contests yet')).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('manage-contests-filter-history'));
    expect(await screen.findByTestId('manage-contests-row-contest-final')).toBeInTheDocument();
  });

  it('holds Create contest in an inactive league, with the API\'s reason, and still opens Contest types', async () => {
    primeCommonMocks({ leagueActive: false });
    primeContests([]);

    renderManageContestsPage();

    expect(await screen.findByRole('heading', { name: 'No contests yet' })).toBeInTheDocument();
    expect(screen.getByTestId('manage-contests-create')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('This league is inactive, so it takes no changes until a commissioner activates it again.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Create contest' })).not.toBeInTheDocument();
    expect(screen.getByTestId('manage-contests-contest-types-link')).toHaveAttribute('href', '/league/BIGDAWGS/admin/contest-types');
  });

  it('shows an error instead of an empty list when the contest list fails to load', async () => {
    primeCommonMocks();
    listCurrentContestsMock.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Boom' } },
      status: 500,
    });

    renderManageContestsPage();

    expect(await screen.findByText("We couldn't load contests for this league.")).toBeInTheDocument();
    expect(screen.queryByText('No contests are in setup, open or live.')).not.toBeInTheDocument();
  });

  it('shows the league load error with a way back when the league cannot be read', async () => {
    primeCommonMocks();
    getLeagueByCodeMock.mockResolvedValue({
      error: { error: { code: 'LEAGUE_NOT_FOUND', kind: 'NOT_FOUND', message: 'No league' } },
      status: 404,
    });

    renderManageContestsPage();

    expect(await screen.findByRole('link', { name: 'Back to welcome' })).toHaveAttribute('href', '/welcome');
    expect(screen.queryByTestId('manage-contests')).not.toBeInTheDocument();
    expect(listCurrentContestsMock).not.toHaveBeenCalled();
  });
});
