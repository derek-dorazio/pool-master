import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { ContestLeaderboardPage } from './contest-leaderboard-page';
import { bracketLeagueContextFixture } from './test/bracket-fixtures';
import { standingWith, survivorPicks } from './test/entry-standing-fixtures';
import { pickEmBoardContestFixture, playoffSurvivorContestFixture, playoffSurvivorLeaderboardFixture, survivorLeaderboardFixture } from './test/pick-em-fixtures';

const {
  getSurvivorLeaderboardMock,
  getPickEmLeaderboardMock,
  getContestLeaderboardMock,
  getContestMock,
  getLeagueMock,
  getContestEntryStandingMock,
  getGamePicksMock,
  listEventRoundsMock,
  mockLogger,
} = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockImplementation(() => logger);
  return {
    getSurvivorLeaderboardMock: vi.fn(),
    getPickEmLeaderboardMock: vi.fn(),
    getContestLeaderboardMock: vi.fn(),
    getContestMock: vi.fn(),
    getLeagueMock: vi.fn(),
    getContestEntryStandingMock: vi.fn(),
    getGamePicksMock: vi.fn(),
    listEventRoundsMock: vi.fn(),
    mockLogger: logger,
  };
});

bindApiMocks({
  getSurvivorLeaderboard: getSurvivorLeaderboardMock,
  getPickEmLeaderboard: getPickEmLeaderboardMock,
  getContest: getContestMock,
  getContestLeaderboard: getContestLeaderboardMock,
  getLeague: getLeagueMock,
  getContestEntryStanding: getContestEntryStandingMock,
  getGamePicks: getGamePicksMock,
  listEventRounds: listEventRoundsMock,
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
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[{ pathname: '/league/BIGDAWGS/contests/contest-1/leaderboard', search }]}>
        <Routes>
          <Route element={<ContestLeaderboardPage />} path="/league/:leagueCode/contests/:contestId/leaderboard" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function primeMocks(
  board = survivorLeaderboardFixture(),
  contest = pickEmBoardContestFixture({ status: 'ACTIVE', contestType: 'SURVIVOR' }),
) {
  getContestMock.mockResolvedValue({ data: { contest } });
  getSurvivorLeaderboardMock.mockResolvedValue({ data: board });
  getLeagueMock.mockResolvedValue({ data: bracketLeagueContextFixture() });
  getContestEntryStandingMock.mockImplementation(({ path, query }: { path: { entryId: string }; query: { contestSeasonSlotId?: string } }) =>
    Promise.resolve({ data: standingWith(survivorPicks(), { id: path.entryId, contestSeasonSlotId: query.contestSeasonSlotId, slotResult: null }) }));
}

/** The rows on screen, in order. */
const shownEntryIds = () => screen.getAllByTestId(/^contest-leaderboard-entry-entry-/).map((row) => row.getAttribute('data-entry-id'));

describe('Survivor contest leaderboard', () => {
  afterEach(() => {
    for (const mock of [getSurvivorLeaderboardMock, getPickEmLeaderboardMock, getContestLeaderboardMock, getContestMock, getLeagueMock, getContestEntryStandingMock, getGamePicksMock, listEventRoundsMock]) {
      mock.mockReset();
    }
  });

  it('lists each entry with its place, status, weeks survived and its pick in the week being played once that shows, every row closed, reading no entry\'s picks and no other board', async () => {
    primeMocks();
    renderLeaderboard();

    expect(await screen.findByTestId('contest-leaderboard-position-entry-1')).toHaveTextContent('1');
    expect(shownEntryIds()).toEqual(['entry-1', 'entry-2']);
    expect(screen.getByTestId('survivor-leaderboard-standing-entry-1')).toHaveTextContent(/^In$/);
    expect(screen.getByTestId('survivor-leaderboard-standing-entry-2')).toHaveTextContent('Out · Week 2');
    expect(screen.getByTestId('survivor-leaderboard-standing-entry-1')).toHaveClass('bg-[var(--status-active-surface)]');
    expect(screen.getByTestId('survivor-leaderboard-standing-entry-2')).toHaveClass('bg-[var(--status-neutral-surface)]');
    expect(screen.getByTestId('survivor-leaderboard-pick-entry-2')).toHaveTextContent('Picked CHI');
    // The API sends no pick before its game kicks off, the viewer's own included.
    expect(screen.queryByTestId('survivor-leaderboard-pick-entry-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-leaderboard-total-entry-1')).toHaveTextContent('1');
    expect(screen.getByTestId('contest-leaderboard-entry-entry-1')).toHaveTextContent('Weeks');
    expect(screen.getByTestId('survivor-leaderboard-still-in')).toHaveTextContent('1 entry still in.');
    for (const entryId of ['entry-1', 'entry-2']) {
      expect(screen.getByTestId(`contest-leaderboard-entry-toggle-${entryId}`)).toHaveAttribute('aria-expanded', 'false');
    }
    for (const unread of [getContestEntryStandingMock, getGamePicksMock, getPickEmLeaderboardMock, getContestLeaderboardMock]) {
      expect(unread).not.toHaveBeenCalled();
    }
  });

  it('reads one entry\'s pick when its row is opened, in the week under way with a link to the entry\'s own page, and in the earlier week the viewer turns to', async () => {
    primeMocks();
    renderLeaderboard();

    fireEvent.click(await screen.findByTestId('contest-leaderboard-entry-toggle-entry-2'));

    expect(await screen.findByTestId('entry-standing-survivor')).toHaveTextContent('KC at BUF✗ Lost 20–⁠24 · Life lost');
    expect(screen.getByTestId('contest-leaderboard-entry-page-entry-2')).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-1/entries/entry-2');
    expect(getContestEntryStandingMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: { contestId: 'contest-1', entryId: 'entry-2' }, query: { contestSeasonSlotId: 'slot-week-2' } }));

    fireEvent.change(screen.getByTestId('survivor-leaderboard-week-switcher'), { target: { value: 'slot-week-1' } });

    await waitFor(() => expect(getContestEntryStandingMock).toHaveBeenLastCalledWith(expect.objectContaining({ query: { contestSeasonSlotId: 'slot-week-1' } })));
  });

  it('names a week called off in the page\'s cancelled notice, from the board\'s own list of weeks', async () => {
    const board = survivorLeaderboardFixture();
    primeMocks({ ...board, weeks: [{ ...board.weeks[0], status: 'CANCELLED' }, ...board.weeks.slice(1)] });
    renderLeaderboard();

    expect(await screen.findByTestId('contest-schedule-notice')).toHaveTextContent('Week 1');
  });

  it('heads a final board with its winner and the weeks they survived', async () => {
    const board = survivorLeaderboardFixture({ contestStatus: 'COMPLETED', checkAgainAt: null });
    primeMocks(board, pickEmBoardContestFixture({ status: 'COMPLETED', contestType: 'SURVIVOR' }));
    renderLeaderboard();

    const winners = await screen.findByTestId('contest-winners');
    expect(winners).toHaveTextContent('Morgan’s Picks');
    expect(winners).toHaveTextContent('Weeks survived: 1');
  });

  it('asks the API for the viewer\'s entries with My entries on, and for those a search finds, and shows the rows it answers', async () => {
    primeMocks();
    const board = survivorLeaderboardFixture();
    // The API's answers to My entries and to the search; its narrowing has its own tests.
    getSurvivorLeaderboardMock.mockImplementation(({ query }: { query?: { mine?: string; search?: string } }) => Promise.resolve({
      data: { ...board, entries: board.entries.filter((entry) => (!query?.mine || entry.id === 'entry-1') && !query?.search) },
    }));
    renderLeaderboard('?mine=1');

    expect(await screen.findByTestId('contest-leaderboard-my-entries')).toBeChecked();
    await waitFor(() => expect(shownEntryIds()).toEqual(['entry-1']));

    fireEvent.change(screen.getByTestId('contest-leaderboard-search'), { target: { value: 'nobody' } });

    expect(await screen.findByTestId('contest-leaderboard-no-match')).toBeInTheDocument();
    expect(getSurvivorLeaderboardMock).toHaveBeenCalledWith(expect.objectContaining({ query: expect.objectContaining({ mine: 'true', search: 'nobody' }) as unknown }));
  });

  it('says picks show from kickoff before the first week starts, offering no week to turn to', async () => {
    const before = survivorLeaderboardFixture();
    primeMocks({ ...before, standsLevel: true, currentWeekId: 'slot-week-1', weeks: before.weeks.map((week) => ({ ...week, status: 'SCHEDULED', started: false })) });
    renderLeaderboard();

    expect(await screen.findByTestId('survivor-leaderboard-not-started')).toHaveTextContent('Picks show from each game\'s kickoff.');
    expect(screen.queryByTestId('survivor-leaderboard-week-switcher')).not.toBeInTheDocument();
  });

  it('says no entry has submitted a week yet, counting none still in, for a board with none', async () => {
    primeMocks(survivorLeaderboardFixture({ entries: [] }));
    renderLeaderboard();

    expect(await screen.findByTestId('contest-leaderboard-entries')).toHaveTextContent('No entry has submitted a week yet.');
    expect(screen.queryByTestId('survivor-leaderboard-still-in')).not.toBeInTheDocument();
  });

  it('names the round a playoff survivor entry went out in by the contest\'s covered slot, with no read of the event\'s rounds', async () => {
    primeMocks(playoffSurvivorLeaderboardFixture(), playoffSurvivorContestFixture());
    renderLeaderboard();

    expect(await screen.findByTestId('survivor-leaderboard-standing-entry-2')).toHaveTextContent('Out · Conference Championship');
    expect(screen.queryByText('Round 1')).not.toBeInTheDocument();
    expect(listEventRoundsMock).not.toHaveBeenCalled();
  });

  it('reads a two-life contest\'s rules as a loss costing a life and a second putting the entry out, with whether teams can be picked again, from the rules the API sends with the board', async () => {
    primeMocks(survivorLeaderboardFixture({ rules: { contestType: 'SURVIVOR', lives: 2, reuseTeamsOnceAllUsed: false } }));
    renderLeaderboard();

    const rules = await screen.findByTestId('contest-leaderboard-header-meta');
    expect(rules).toHaveTextContent('Pick one team to win each week, and never the same team twice. A loss, a tie or a week not submitted before entries close costs a life. You can lose once and stay in; a second loss puts you out.');
    expect(rules).not.toHaveTextContent('puts the entry out');
  });

  it('reads a one-life contest\'s rules as a loss putting the entry out, with teams picked again once every team is used when the contest allows it', async () => {
    primeMocks(survivorLeaderboardFixture({ rules: { contestType: 'SURVIVOR', lives: 1, reuseTeamsOnceAllUsed: true } }));
    renderLeaderboard();

    expect(await screen.findByTestId('contest-leaderboard-header-meta')).toHaveTextContent('Pick one team to win each week, and never the same team twice until every team has been picked. A loss, a tie or a week not submitted before entries close puts the entry out; the last entries standing win.');
  });
});
