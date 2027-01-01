import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContestBoard } from '@poolmaster/contract';
import type { ContestDetailDto, ContestEntryStandingSummaryDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { ContestLeaderboardPage } from './contest-leaderboard-page';
import { bracketContestFixture, bracketLeaderboardFixture, bracketLeagueContextFixture } from './test/bracket-fixtures';
import { pickEmPicks, standingWith } from './test/entry-standing-fixtures';
import { rosterContestFixture, rosterLeaderboardFixture } from './test/leaderboard-fixtures';
import { pickEmBoardContestFixture, pickEmLeaderboardFixture, survivorLeaderboardFixture } from './test/pick-em-fixtures';
import { squaresBoardFixture, squaresContestFixture } from './test/squares-fixtures';

const api = vi.hoisted(() => ({
  getBracketLeaderboard: vi.fn(),
  getContest: vi.fn(),
  getContestEntryStanding: vi.fn(),
  getContestLeaderboard: vi.fn(),
  getGamePicks: vi.fn(),
  getLeague: vi.fn(),
  getPickEmLeaderboard: vi.fn(),
  getSquaresBoard: vi.fn(),
  getSurvivorLeaderboard: vi.fn(),
}));

bindApiMocks(api);

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, isRootAdmin: false, user: { id: 'user-1', isRootAdmin: false }, clearSession: vi.fn() }),
}));

/** Each board the API names, with the read that answers it. */
const BOARD_READS = {
  [ContestBoard.ROSTER]: api.getContestLeaderboard,
  [ContestBoard.PICK_EM]: api.getPickEmLeaderboard,
  [ContestBoard.SURVIVOR]: api.getSurvivorLeaderboard,
  [ContestBoard.BRACKET]: api.getBracketLeaderboard,
  [ContestBoard.SQUARES]: api.getSquaresBoard,
};

type RankedBoard = { entries: ContestEntryStandingSummaryDto[] };
type Ranked = [board: ContestBoard, contest: ContestDetailDto, answer: RankedBoard, rowTestId: string];

const PICK_EM: Ranked = [ContestBoard.PICK_EM, pickEmBoardContestFixture({ status: 'ACTIVE' }), pickEmLeaderboardFixture(), 'contest-leaderboard-entry-'];
const SURVIVOR: Ranked = [ContestBoard.SURVIVOR, pickEmBoardContestFixture({ status: 'ACTIVE', contestType: 'SURVIVOR' }), survivorLeaderboardFixture(), 'contest-leaderboard-entry-'];
const BRACKET: Ranked = [ContestBoard.BRACKET, bracketContestFixture({ status: 'ACTIVE' }), bracketLeaderboardFixture(), 'bracket-leaderboard-row-'];
const ROSTER: Ranked = [ContestBoard.ROSTER, rosterContestFixture(), rosterLeaderboardFixture(), 'contest-leaderboard-entry-'];

beforeEach(() => {
  for (const read of Object.values(api)) read.mockReset();
  api.getLeague.mockResolvedValue({ data: bracketLeagueContextFixture() });
});

/** Opens the page on a contest whose board is `board`, answered with `answer`. */
function openPage(board: ContestBoard, contest: ContestDetailDto, answer: unknown, search = '') {
  api.getContest.mockResolvedValue({ data: { contest } });
  if (!BOARD_READS[board].getMockImplementation()) BOARD_READS[board].mockResolvedValue({ data: answer });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } })}>
      <MemoryRouter initialEntries={[{ pathname: '/league/BIGDAWGS/contests/contest-1', search }]}>
        <Routes>
          <Route element={<ContestLeaderboardPage />} path="/league/:leagueCode/contests/:contestId" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('ContestLeaderboardPage: the board the contest names', () => {
  it.each<[ContestBoard, ContestDetailDto, unknown, string]>([
    [ROSTER[0], ROSTER[1], ROSTER[2], 'contest-leaderboard-entry-entry-1'],
    [PICK_EM[0], PICK_EM[1], PICK_EM[2], 'contest-leaderboard-entry-entry-1'],
    [SURVIVOR[0], SURVIVOR[1], SURVIVOR[2], 'contest-leaderboard-entry-entry-1'],
    [BRACKET[0], BRACKET[1], BRACKET[2], 'bracket-leaderboard-row-entry-1'],
    [ContestBoard.SQUARES, squaresContestFixture({ status: 'ACTIVE' }), squaresBoardFixture(), 'squares-board'],
  ])('reads and shows the %s board alone, and no entry\'s picks', async (board, contest, answer, shownTestId) => {
    openPage(board, contest, answer);

    expect(await screen.findByTestId(shownTestId)).toBeInTheDocument();
    const boardsRead = Object.entries(BOARD_READS).filter(([, read]) => read.mock.calls.length > 0).map(([name]) => name);
    expect(boardsRead).toEqual([board]);
    expect(api.getContestEntryStanding).not.toHaveBeenCalled();
    expect(api.getGamePicks).not.toHaveBeenCalled();
  });

  it.each([PICK_EM, SURVIVOR, BRACKET])('asks the API for the viewer\'s entries on the %s board with My entries on, and shows the rows it answers', async (board, contest, answer, rowTestId) => {
    // The API's answer to My entries (#3173); its narrowing has its own tests.
    BOARD_READS[board].mockImplementation(({ query }: { query?: { mine?: string } }) => Promise.resolve({
      data: { ...answer, entries: answer.entries.filter((entry) => !query?.mine || entry.id === 'entry-1') },
    }));
    openPage(board, contest, answer, '?mine=1');

    expect(await screen.findByTestId('contest-leaderboard-my-entries')).toBeChecked();
    expect(await screen.findByTestId(`${rowTestId}entry-1`)).toBeInTheDocument();
    expect(screen.queryByTestId(`${rowTestId}entry-2`)).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('contest-leaderboard-my-entries'));

    expect(await screen.findByTestId(`${rowTestId}entry-2`)).toBeInTheDocument();
  });

  it.each([PICK_EM, SURVIVOR])('asks the API for the entries a search of the %s board finds, and shows the rows it answers', async (board, contest, answer) => {
    BOARD_READS[board].mockImplementation(({ query }: { query?: { search?: string } }) => Promise.resolve({
      data: { ...answer, entries: answer.entries.filter((entry) => !query?.search || entry.id === 'entry-1') },
    }));
    openPage(board, contest, answer);

    fireEvent.change(await screen.findByTestId('contest-leaderboard-search'), { target: { value: 'whoever' } });

    await waitFor(() => expect(screen.queryByTestId('contest-leaderboard-entry-entry-2')).not.toBeInTheDocument());
    expect(screen.getByTestId('contest-leaderboard-entry-entry-1')).toBeInTheDocument();
    expect(BOARD_READS[board]).toHaveBeenCalledWith(expect.objectContaining({ query: expect.objectContaining({ search: 'whoever' }) as unknown }));
  });

  it('reads a pick\'em board again when its answer says to, keeping an opened entry open, and never reads a final one again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const [board, contest] = PICK_EM;
      const answer = pickEmLeaderboardFixture();
      api.getContestEntryStanding.mockResolvedValue({ data: standingWith(pickEmPicks(), { id: 'entry-2', contestSeasonSlotId: 'slot-week-2' }) });
      const { unmount } = openPage(board, contest, answer);
      fireEvent.click(await screen.findByTestId('contest-leaderboard-entry-toggle-entry-2'));
      await screen.findByTestId('entry-standing-pick-em');
      api.getPickEmLeaderboard.mockResolvedValue({ data: { ...answer, entries: answer.entries.map((entry) => ({ ...entry, totalText: '4' })) } });

      await act(() => vi.advanceTimersByTimeAsync(30_000));

      expect(await screen.findByTestId('contest-leaderboard-total-entry-2')).toHaveTextContent('4');
      expect(screen.getByTestId('contest-leaderboard-entry-toggle-entry-2')).toHaveAttribute('aria-expanded', 'true');
      unmount();

      api.getPickEmLeaderboard.mockResolvedValue({ data: { ...answer, contestStatus: 'COMPLETED', checkAgainAt: null } });
      openPage(board, pickEmBoardContestFixture({ status: 'COMPLETED' }), answer);
      await screen.findByTestId('contest-leaderboard-position-entry-2');
      const readsOnceFinal = api.getPickEmLeaderboard.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(api.getPickEmLeaderboard.mock.calls.length).toBe(readsOnceFinal);
    } finally {
      vi.useRealTimers();
    }
  });
});
