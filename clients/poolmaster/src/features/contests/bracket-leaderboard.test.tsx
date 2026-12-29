import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType, useParams } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { ContestLeaderboardPage } from './contest-leaderboard-page';
import {
  bracketContestFixture,
  bracketLeaderboardFixture,
  bracketLeagueContextFixture,
} from './test/bracket-fixtures';

const {
  getBracketLeaderboardMock,
  getContestLeaderboardMock,
  getContestMock,
  getEventMock,
  getGamePicksMock,
  getLeagueMock,
  mockLogger,
} = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockImplementation(() => logger);
  return {
    getBracketLeaderboardMock: vi.fn(),
    getContestLeaderboardMock: vi.fn(),
    getContestMock: vi.fn(),
    getEventMock: vi.fn(),
    getGamePicksMock: vi.fn(),
    getLeagueMock: vi.fn(),
    mockLogger: logger,
  };
});

bindApiMocks({
  getBracketLeaderboard: getBracketLeaderboardMock,
  getContest: getContestMock,
  getContestLeaderboard: getContestLeaderboardMock,
  getEvent: getEventMock,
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

function Destination({ testId }: { testId: string }) {
  const { entryId } = useParams<{ entryId: string }>();
  return <div data-testid={testId}>{entryId}</div>;
}

/** The page's address and how it last moved, so a test can tell a replace from a push. */
function AddressProbe() {
  const location = useLocation();
  return <div data-testid="address">{`${location.search}|${useNavigationType()}`}</div>;
}

function renderLeaderboard(search = '') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[{ pathname: '/league/BIGDAWGS/contests/contest-1/leaderboard', search }]}>
        <Routes>
          <Route element={<><ContestLeaderboardPage /><AddressProbe /></>} path="/league/:leagueCode/contests/:contestId/leaderboard" />
          <Route element={<><Destination testId="bracket-destination" /><AddressProbe /></>} path="/league/:leagueCode/contests/:contestId/leaderboard/:entryId" />
          <Route element={<Destination testId="entry-destination" />} path="/league/:leagueCode/contests/:contestId/entries/:entryId" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function primeMocks() {
  getContestMock.mockResolvedValue({ data: { contest: bracketContestFixture({ status: 'ACTIVE' }) } });
  getLeagueMock.mockResolvedValue({ data: bracketLeagueContextFixture() });
  getEventMock.mockResolvedValue({ data: { event: { id: 'event-1', sport: 'BASKETBALL', sportLeagueId: 'sport-league-1', startDate: '2099-03-19T16:00:00.000Z' } } });
}

describe('Bracket contest leaderboard', () => {
  afterEach(() => {
    for (const mock of [getBracketLeaderboardMock, getContestLeaderboardMock, getContestMock, getEventMock, getGamePicksMock, getLeagueMock]) {
      mock.mockReset();
    }
  });

  it('ranks a bracket contest\'s entries from the bracket board with place, entry with its bracket icon and (i), champion, points and most possible, and never reads the roster board', async () => {
    primeMocks();
    getBracketLeaderboardMock.mockResolvedValue({ data: bracketLeaderboardFixture() });
    renderLeaderboard();

    const leader = await screen.findByTestId('bracket-leaderboard-row-entry-2');
    expect(within(leader).getByTestId('bracket-leaderboard-place-entry-2')).toHaveTextContent('1');
    expect(leader).toHaveTextContent('Chalk All The Way');
    expect(leader).not.toHaveTextContent('Derek’s Great Golf Guys');
    expect(within(leader).getByRole('button', { name: 'About Chalk All The Way' })).toBeInTheDocument();
    expect(within(leader).getByRole('link', { name: 'View bracket: Chalk All The Way' })).toHaveAttribute('title', 'View bracket');
    expect(within(leader).getByTestId('bracket-leaderboard-champion-entry-2')).toHaveTextContent('1Duke');
    expect(within(leader).getByTestId('bracket-leaderboard-champion-entry-2')).toHaveAttribute('data-mark', 'none');
    expect(within(leader).getByTestId('bracket-leaderboard-points-entry-2')).toHaveTextContent('12');
    expect(within(leader).getByTestId('bracket-leaderboard-max-entry-2')).toHaveTextContent('20');
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent.replace(/[^A-Za-z]/g, ''))).toEqual(['Place', 'Entry', 'Champion', 'Pts', 'Max']);

    const mine = screen.getByTestId('bracket-leaderboard-row-entry-1');
    expect(mine).toHaveTextContent('Yours');
    expect(screen.getByTestId('bracket-leaderboard-my-best')).toHaveTextContent('Your best: 2 · Derek’s Bracket, 8');
    expect(getContestLeaderboardMock).not.toHaveBeenCalled();
  });

  it('strikes an entry\'s champion through in red with a cross once that team is out', async () => {
    primeMocks();
    getBracketLeaderboardMock.mockResolvedValue({ data: bracketLeaderboardFixture() });
    renderLeaderboard();

    // Once the viewer's league has loaded the board stops re-rendering its rows.
    await screen.findByText('Yours');
    const champion = screen.getByTestId('bracket-leaderboard-champion-entry-1');
    expect(champion).toHaveAttribute('data-mark', 'wrong');
    expect(within(champion).getByText('Houston')).toHaveClass('line-through');
    expect(within(champion).getByLabelText('Wrong')).toBeInTheDocument();
  });

  it('keeps the Entry column pinned while the board scrolls sideways, a long name cut short (whole on hover) so its (i) stays beside it', async () => {
    primeMocks();
    getBracketLeaderboardMock.mockResolvedValue({ data: bracketLeaderboardFixture() });
    renderLeaderboard();

    const header = (await screen.findByRole('columnheader', { name: 'Entry' }));
    expect(header).toHaveClass('sticky', 'left-0');
    expect(within(screen.getByTestId('bracket-leaderboard-row-entry-2')).getAllByRole('cell')[1]).toHaveClass('sticky', 'left-0');
    expect(screen.getByRole('columnheader', { name: 'Champion' })).not.toHaveClass('sticky');
    const name = screen.getByTestId('bracket-leaderboard-entry-link-entry-2');
    expect(name).toHaveClass('truncate');
    expect(name).toHaveAttribute('title', 'Chalk All The Way');
  });

  it('opens an entry\'s bracket on its own page from its bracket icon, reading no picks on the board', async () => {
    primeMocks();
    getBracketLeaderboardMock.mockResolvedValue({ data: bracketLeaderboardFixture() });
    renderLeaderboard();

    await screen.findByText('Yours');
    fireEvent.click(screen.getByRole('link', { name: 'View bracket: Chalk All The Way' }));

    expect(await screen.findByTestId('bracket-destination')).toHaveTextContent('entry-2');
    expect(getGamePicksMock).not.toHaveBeenCalled();
  });

  it('goes on to the bracket page of the entry a link names (?entry=), by replace, so Back leaves the contest', async () => {
    primeMocks();
    getBracketLeaderboardMock.mockResolvedValue({ data: bracketLeaderboardFixture() });
    renderLeaderboard('?entry=entry-2');

    expect(await screen.findByTestId('bracket-destination')).toHaveTextContent('entry-2');
    expect(screen.getByTestId('address')).toHaveTextContent(/^\|REPLACE$/);
  });

  it('asks the API for the viewer\'s entries with My entries on, shows the rows it answers, and stays on the board for a linked entry they leave out', async () => {
    primeMocks();
    const board = bracketLeaderboardFixture();
    // The API's answer to My entries (#3173): the viewer's entry-1 alone; its narrowing has its own tests.
    getBracketLeaderboardMock.mockImplementation((options: unknown) => Promise.resolve({
      data: JSON.stringify(options).includes('"mine"') ? { ...board, entries: board.entries.filter((entry) => entry.id === 'entry-1') } : board,
    }));
    renderLeaderboard('?mine=1&entry=entry-2');

    expect(await screen.findByTestId('contest-leaderboard-my-entries')).toBeChecked();
    expect(await screen.findByTestId('bracket-leaderboard-row-entry-1')).toBeInTheDocument();
    expect(screen.queryByTestId('bracket-leaderboard-row-entry-2')).not.toBeInTheDocument();
    expect(JSON.stringify(getBracketLeaderboardMock.mock.calls)).toContain('"mine":"true"');
    expect(screen.queryByTestId('bracket-destination')).not.toBeInTheDocument();
    expect(getGamePicksMock).not.toHaveBeenCalled();
  });

  it('opens an entry\'s filled bracket from its name on the board', async () => {
    primeMocks();
    getBracketLeaderboardMock.mockResolvedValue({ data: bracketLeaderboardFixture() });
    renderLeaderboard();

    // Once the viewer's league has loaded the board stops re-rendering its rows.
    await screen.findByText('Yours');
    fireEvent.click(screen.getByTestId('bracket-leaderboard-entry-link-entry-2'));

    expect(await screen.findByTestId('entry-destination')).toHaveTextContent('entry-2');
  });

  it('shows a dash for the champion of an entry that picked none, and leaves its points blank while the API gives it no total', async () => {
    primeMocks();
    const board = bracketLeaderboardFixture();
    getBracketLeaderboardMock.mockResolvedValue({
      data: {
        ...board,
        entries: board.entries.map((entry) => (entry.id === 'entry-1'
          ? { ...entry, displayPosition: null, position: null, totalText: null, standing: { kind: 'BRACKET', champion: null, maxPossiblePoints: 0 } }
          : entry)),
      },
    });
    renderLeaderboard();

    await screen.findByText('Yours');
    const mine = screen.getByTestId('bracket-leaderboard-row-entry-1');
    expect(within(mine).getByTestId('bracket-leaderboard-champion-entry-1')).toHaveTextContent('—');
    expect(within(mine).getByTestId('bracket-leaderboard-points-entry-1')).toBeEmptyDOMElement();
  });

  it('says what the final scored once it is played, since tiebreakers are measured against it', async () => {
    primeMocks();
    getBracketLeaderboardMock.mockResolvedValue({ data: bracketLeaderboardFixture({ finalTotalPoints: 138 }) });
    renderLeaderboard();

    expect(await screen.findByTestId('bracket-leaderboard-final-total')).toHaveTextContent('The final scored 138 total points');
  });

  it('says a cancelled event scores nothing in the shared schedule notice, with no settled note and no winners, once the contest is Final', async () => {
    primeMocks();
    const board = bracketLeaderboardFixture();
    const contest = bracketContestFixture({ status: 'COMPLETED' });
    getContestMock.mockResolvedValue({ data: { contest: { ...contest, sportEvents: contest.sportEvents.map((event) => ({ ...event, status: 'CANCELLED' as const })) } } });
    getBracketLeaderboardMock.mockResolvedValue({ data: { ...board, eventCancelled: true, events: board.events.map((event) => ({ ...event, status: 'CANCELLED' as const })) } });
    renderLeaderboard();

    expect(await screen.findByTestId('contest-schedule-notice')).toHaveTextContent('March Madness cancelled: no points.');
    expect(screen.queryByTestId('contest-leaderboard-settled-note')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-winners')).not.toBeInTheDocument();
  });

  it('shows the picks-not-revealed state when the server refuses the board before the event starts', async () => {
    primeMocks();
    getContestMock.mockResolvedValue({ data: { contest: bracketContestFixture({ status: 'OPEN' }) } });
    getBracketLeaderboardMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN', message: 'Picks are hidden.' } },
      status: 400,
    });
    renderLeaderboard();

    const hidden = await screen.findByTestId('contest-leaderboard-error-CONTEST_LEADERBOARD_PICKS_HIDDEN');
    expect(hidden).toHaveTextContent('Scores appear once picks are revealed.');
    expect(getContestLeaderboardMock).not.toHaveBeenCalled();
  });
});
