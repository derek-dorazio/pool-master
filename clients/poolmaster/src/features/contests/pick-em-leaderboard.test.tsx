import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { ContestLeaderboardPage } from './contest-leaderboard-page';
import { bracketLeagueContextFixture } from './test/bracket-fixtures';
import { pickEmPicks, standingWith } from './test/entry-standing-fixtures';
import { pickEmBoardContestFixture, pickEmLeaderboardFixture } from './test/pick-em-fixtures';

const {
  getPickEmLeaderboardMock,
  getContestLeaderboardMock,
  getContestMock,
  getContestEntryStandingMock,
  getGamePicksMock,
  getLeagueMock,
  mockLogger,
} = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockImplementation(() => logger);
  return {
    getPickEmLeaderboardMock: vi.fn(),
    getContestLeaderboardMock: vi.fn(),
    getContestMock: vi.fn(),
    getContestEntryStandingMock: vi.fn(),
    getGamePicksMock: vi.fn(),
    getLeagueMock: vi.fn(),
    mockLogger: logger,
  };
});

bindApiMocks({
  getPickEmLeaderboard: getPickEmLeaderboardMock,
  getContest: getContestMock,
  getContestLeaderboard: getContestLeaderboardMock,
  getContestEntryStanding: getContestEntryStandingMock,
  getGamePicks: getGamePicksMock,
  getLeague: getLeagueMock,
});

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    isLoading: false,
    isRootAdmin: false,
    user: {
      id: 'user-1',
      email: 'member@example.com',
      username: 'member@example.com',
      firstName: 'Morgan',
      lastName: 'Member',
      isActive: true,
      isRootAdmin: false,
      createdAt: '2026-04-15T00:00:00.000Z',
    },
    clearSession: vi.fn(),
  }),
}));

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

function renderLeaderboard(search = '') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[{ pathname: '/league/BIGDAWGS/contests/contest-1/leaderboard', search }]}>
        <Routes>
          <Route element={<ContestLeaderboardPage />} path="/league/:leagueCode/contests/:contestId/leaderboard" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** `entryId`'s row as its own read opens it, in the week asked for. */
function openedRow(entryId: string, contestSeasonSlotId: string | undefined) {
  return { data: standingWith(pickEmPicks(), { id: entryId, contestSeasonSlotId, slotResult: { displayPosition: 'T1', totalText: '1' } }) };
}

function primeMocks(board = pickEmLeaderboardFixture(), contestStatus: 'ACTIVE' | 'COMPLETED' = 'ACTIVE') {
  getContestMock.mockResolvedValue({ data: { contest: pickEmBoardContestFixture({ status: contestStatus }) } });
  getPickEmLeaderboardMock.mockResolvedValue({ data: { ...board, contestStatus } });
  getLeagueMock.mockResolvedValue({ data: bracketLeagueContextFixture() });
  getContestEntryStandingMock.mockImplementation(({ path, query }: { path: { entryId: string }; query: { contestSeasonSlotId?: string } }) => Promise.resolve(openedRow(path.entryId, query.contestSeasonSlotId)));
}

/** The rows on screen, in order. */
const shownEntryIds = () => screen.getAllByTestId(/^contest-leaderboard-entry-entry-/).map((row) => row.getAttribute('data-entry-id'));

describe('Pick\'em contest leaderboard', () => {
  afterEach(() => {
    for (const mock of [getPickEmLeaderboardMock, getContestLeaderboardMock, getContestMock, getLeagueMock, getContestEntryStandingMock, getGamePicksMock]) {
      mock.mockReset();
    }
  });

  it('lists each entry with its place, season total, picks right and picks winning now, every row closed, the viewer\'s own too, reading no entry\'s picks', async () => {
    primeMocks();
    renderLeaderboard();

    expect(await screen.findByTestId('contest-leaderboard-position-entry-2')).toHaveTextContent('1');
    expect(shownEntryIds()).toEqual(['entry-2', 'entry-1']);
    expect(screen.getByTestId('contest-leaderboard-total-entry-2')).toHaveTextContent('3');
    expect(screen.getByTestId('contest-leaderboard-note-entry-2')).toHaveTextContent('3 right · 1 winning now');
    expect(screen.getByTestId('contest-leaderboard-note-entry-1')).toHaveTextContent('1 right · 0 winning now');
    await waitFor(() => expect(screen.getByTestId('contest-leaderboard-entry-entry-1')).toHaveAttribute('data-mine', 'true'));
    for (const entryId of ['entry-1', 'entry-2']) {
      expect(screen.getByTestId(`contest-leaderboard-entry-toggle-${entryId}`)).toHaveAttribute('aria-expanded', 'false');
    }
    expect(screen.getByTestId('contest-leaderboard-header-meta')).toHaveTextContent('Straight up');
    expect(getContestEntryStandingMock).not.toHaveBeenCalled();
    // Neither the lineup board nor the viewer's own pick sheet is this page's to read.
    expect(getContestLeaderboardMock).not.toHaveBeenCalled();
    expect(getGamePicksMock).not.toHaveBeenCalled();
  });

  it('says only the picks right, and nothing about winning now, while no game is being played', async () => {
    const board = pickEmLeaderboardFixture();
    primeMocks({ ...board, entries: board.entries.map((entry) => ({ ...entry, standing: { kind: 'PICK_EM', correctPickCount: 3, winningInPlayPickCount: null } })) });
    renderLeaderboard();

    expect(await screen.findByTestId('contest-leaderboard-note-entry-2')).toHaveTextContent(/^3 right$/);
  });

  it('reads one entry\'s picks when its row is opened, in the week under way, and shows them by game with a link to the entry\'s own page until it is closed', async () => {
    primeMocks();
    renderLeaderboard();
    const toggle = await screen.findByTestId('contest-leaderboard-entry-toggle-entry-2');

    fireEvent.click(toggle);

    expect(await screen.findByTestId('entry-standing-game-week2-game-1-pick-entry-2')).toHaveTextContent('KC');
    expect(screen.getByTestId('entry-standing-game-week2-game-2-pick-entry-2')).toHaveTextContent('DAL');
    expect(screen.getByTestId('leaderboard-row-slot-entry-2')).toHaveTextContent('Week 2: T1 · 1');
    expect(screen.getByTestId('contest-leaderboard-entry-page-entry-2')).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-1/entries/entry-2');
    expect(getContestEntryStandingMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: { contestId: 'contest-1', entryId: 'entry-2' }, query: { contestSeasonSlotId: 'slot-week-2' } }));

    fireEvent.click(toggle);

    expect(screen.queryByTestId('entry-standing-pick-em')).not.toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('opens an entry on the earlier week the viewer turns to, offering only the weeks that have started', async () => {
    const board = pickEmLeaderboardFixture();
    primeMocks({ ...board, weeks: [...board.weeks, { contestSeasonSlotId: 'slot-week-3', name: 'Week 3', status: 'SCHEDULED', started: false }] });
    renderLeaderboard();
    const switcher = await screen.findByTestId('pick-em-leaderboard-week-switcher');
    expect(switcher).toHaveValue('slot-week-2');
    expect(within(switcher).getAllByRole('option').map((option) => option.getAttribute('value'))).toEqual(['slot-week-1', 'slot-week-2']);

    fireEvent.change(switcher, { target: { value: 'slot-week-1' } });
    fireEvent.click(screen.getByTestId('contest-leaderboard-entry-toggle-entry-2'));

    expect(await screen.findByTestId('leaderboard-row-slot-entry-2')).toHaveTextContent('Week 1: T1 · 1');
    expect(getContestEntryStandingMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ query: { contestSeasonSlotId: 'slot-week-1' } }));
  });

  it('names a week called off in the page\'s cancelled notice, from the board\'s own list of weeks', async () => {
    const board = pickEmLeaderboardFixture();
    primeMocks({ ...board, weeks: [{ ...board.weeks[0], status: 'CANCELLED' }, board.weeks[1]] });
    renderLeaderboard();

    expect(await screen.findByTestId('contest-schedule-notice')).toHaveTextContent('Week 1');
  });

  it('reads the board again when its answer says to, keeping an opened entry open, and never reads a final one again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const board = pickEmLeaderboardFixture();
      primeMocks(board);
      const { unmount } = renderLeaderboard();
      fireEvent.click(await screen.findByTestId('contest-leaderboard-entry-toggle-entry-2'));
      await screen.findByTestId('entry-standing-pick-em');
      getPickEmLeaderboardMock.mockResolvedValue({ data: { ...board, entries: board.entries.map((entry) => ({ ...entry, totalText: '4' })) } });

      await act(() => vi.advanceTimersByTimeAsync(30_000));

      expect(await screen.findByTestId('contest-leaderboard-total-entry-2')).toHaveTextContent('4');
      expect(screen.getByTestId('contest-leaderboard-entry-toggle-entry-2')).toHaveAttribute('aria-expanded', 'true');
      unmount();

      primeMocks({ ...board, checkAgainAt: null }, 'COMPLETED');
      renderLeaderboard();
      await screen.findByTestId('contest-leaderboard-position-entry-2');
      const readsOnceFinal = getPickEmLeaderboardMock.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(getPickEmLeaderboardMock.mock.calls.length).toBe(readsOnceFinal);
    } finally {
      vi.useRealTimers();
    }
  });

  it('heads a final board with its winner and their season total', async () => {
    primeMocks({ ...pickEmLeaderboardFixture(), checkAgainAt: null }, 'COMPLETED');
    renderLeaderboard();

    expect(await screen.findByTestId('contest-winners')).toHaveTextContent('Chalk All The Way');
  });

  it('opens the entry a link names (?entry=), scrolled into view, and leaves the others closed', async () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => undefined);
    primeMocks();
    renderLeaderboard('?entry=entry-1');

    expect(await screen.findByTestId('contest-leaderboard-entry-toggle-entry-1')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('contest-leaderboard-entry-toggle-entry-2')).toHaveAttribute('aria-expanded', 'false');
    expect(scroll).toHaveBeenCalledTimes(1);
    scroll.mockRestore();
  });

  it('asks the API for the viewer\'s entries with My entries on, and for those a search finds, and shows the rows it answers', async () => {
    const board = pickEmLeaderboardFixture();
    primeMocks();
    // The API's answers to My entries and to the search; its narrowing has its own tests.
    getPickEmLeaderboardMock.mockImplementation(({ query }: { query?: { mine?: string; search?: string } }) => Promise.resolve({
      data: { ...board, entries: board.entries.filter((entry) => (!query?.mine || entry.id === 'entry-1') && !query?.search) },
    }));
    renderLeaderboard('?mine=1');

    expect(await screen.findByTestId('contest-leaderboard-my-entries')).toBeChecked();
    await waitFor(() => expect(shownEntryIds()).toEqual(['entry-1']));
    expect(screen.getByTestId('contest-leaderboard-entries-row-count')).toHaveTextContent(`1 of ${board.entries.length} entries`);
    expect(getPickEmLeaderboardMock).toHaveBeenCalledWith(expect.objectContaining({ query: expect.objectContaining({ mine: 'true' }) as unknown }));

    fireEvent.change(screen.getByTestId('contest-leaderboard-search'), { target: { value: 'nobody' } });

    expect(await screen.findByTestId('contest-leaderboard-no-match')).toBeInTheDocument();
    expect(getPickEmLeaderboardMock).toHaveBeenCalledWith(expect.objectContaining({ query: expect.objectContaining({ search: 'nobody' }) as unknown }));
  });

  it('lists entries unranked before the first kickoff and says points show from then', async () => {
    const before = pickEmLeaderboardFixture();
    primeMocks({
      ...before,
      currentWeekId: 'slot-week-1',
      weeks: before.weeks.map((week) => ({ ...week, status: 'SCHEDULED', started: false })),
      entries: before.entries.map((entry) => ({ ...entry, position: null, displayPosition: null, totalText: '0', standing: { kind: 'PICK_EM', correctPickCount: 0, winningInPlayPickCount: null } })),
    });
    renderLeaderboard();

    expect(await screen.findByTestId('pick-em-leaderboard-not-started')).toHaveTextContent('Points show from the first kickoff.');
    expect(screen.getByTestId('contest-leaderboard-position-entry-2')).toHaveTextContent('—');
    expect(screen.queryByTestId('pick-em-leaderboard-week-switcher')).not.toBeInTheDocument();
  });

  it('says no entry has submitted a week yet, with nothing to search, for a board with none', async () => {
    primeMocks(pickEmLeaderboardFixture({ entries: [] }));
    renderLeaderboard();

    expect(await screen.findByTestId('contest-leaderboard-entries')).toHaveTextContent('No entry has submitted a week yet.');
    expect(screen.queryByTestId('contest-leaderboard-search')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-leaderboard-entries-row-count')).not.toBeInTheDocument();
  });

  it('prints how many entries the board lists, above them', async () => {
    const board = pickEmLeaderboardFixture();
    primeMocks(board);
    renderLeaderboard();

    expect(await screen.findByTestId('contest-leaderboard-entries-row-count')).toHaveTextContent(new RegExp(`^${board.entries.length} entries$`));
  });
});
