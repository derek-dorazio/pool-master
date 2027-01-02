import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dismissAllToasts, getShownToasts } from '@/lib/toast-store';
import { errorCodeMessage } from '@/lib/errors';
import { listContestEntriesQueryKey } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { ContestEntryPage } from './contest-entry-page';
import { ContestPage } from './contest-page';
import {
  DRAWN_DIGITS,
  squaresBoardFixture,
  squaresContestFixture,
  squaresBoardGameFixture,
  squaresLeagueContextFixture,
} from './test/squares-fixtures';

const {
  claimSquaresBoxMock,
  clearSquaresBoxMock,
  drawSquaresNumbersMock,
  getContestMock,
  getLeagueMock,
  getSquaresBoardMock,
  mockLogger,
} = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockImplementation(() => logger);
  return {
    claimSquaresBoxMock: vi.fn(),
    clearSquaresBoxMock: vi.fn(),
    drawSquaresNumbersMock: vi.fn(),
    getContestMock: vi.fn(),
    getLeagueMock: vi.fn(),
    getSquaresBoardMock: vi.fn(),
    mockLogger: logger,
  };
});

bindApiMocks({
  claimSquaresBox: claimSquaresBoxMock,
  clearSquaresBox: clearSquaresBoxMock,
  drawSquaresNumbers: drawSquaresNumbersMock,
  getContest: getContestMock,
  getLeague: getLeagueMock,
  getSquaresBoard: getSquaresBoardMock,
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

/** Where the contest page sits in the app's routes: says which contest, and which entry, it was sent to. */
function ContestPageStandIn() {
  const { contestId, leagueCode } = useParams();
  const { search } = useLocation();
  return <p data-testid="contest-page-stand-in">{`${leagueCode ?? ''} ${contestId ?? ''} ${search}`}</p>;
}

function renderPage(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<ContestEntryPage />} path="/league/:leagueCode/contests/:contestId/entries/:entryId" />
          <Route element={<ContestPage />} path="/league/:leagueCode/contests/:contestId/leaderboard" />
          <Route element={<ContestPageStandIn />} path="/league/:leagueCode/contests/:contestId" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}

function primeMocks({
  board = squaresBoardFixture(),
  contest = squaresContestFixture(),
  role = 'MEMBER',
}: {
  board?: ReturnType<typeof squaresBoardFixture>;
  contest?: ReturnType<typeof squaresContestFixture>;
  role?: 'MEMBER' | 'COMMISSIONER';
} = {}) {
  // The API says the contest's page shows its board, and whether this viewer manages it.
  getContestMock.mockResolvedValue({ data: { contest: { ...contest, resultsShown: true, canManage: role === 'COMMISSIONER' } } });
  getSquaresBoardMock.mockResolvedValue({ data: board });
  getLeagueMock.mockResolvedValue({ data: squaresLeagueContextFixture(role) });
}

const box = (rowIndex: number, columnIndex: number) => screen.getByTestId(`squares-box-${rowIndex}-${columnIndex}`);
/** What a screen reader reaches for a box: its peek's button once it opens a peek, else the box itself. */
const boxControl = (rowIndex: number, columnIndex: number) => screen.queryByTestId(`squares-box-${rowIndex}-${columnIndex}-peek`) ?? box(rowIndex, columnIndex);

describe('Squares contest entry links', () => {
  afterEach(() => {
    getContestMock.mockReset();
  });

  it('sends a link to a squares entry, from Make your picks, an email or a short link, to the contest page with that entry opened, where its boxes are claimed on the board', async () => {
    getContestMock.mockResolvedValue({ data: { contest: squaresContestFixture() } });
    renderPage('/league/BIGDAWGS/contests/contest-1/entries/entry-1');

    expect(await screen.findByTestId('contest-page-stand-in')).toHaveTextContent('BIGDAWGS contest-1 ?entry=entry-1');
  });
});

describe('Squares board', () => {
  afterEach(() => {
    dismissAllToasts();
    for (const mock of [
      claimSquaresBoxMock, clearSquaresBoxMock, drawSquaresNumbersMock, getContestMock,
      getLeagueMock, getSquaresBoardMock,
    ]) {
      mock.mockReset();
    }
  });

  it('shows each claimed box by its entry\'s initials with the full name kept for screen readers, the viewer\'s own marked, the team bands, "?" digits and no tabs before the draw, and a line per entry of the viewer\'s with its count', async () => {
    primeMocks();
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    await screen.findByTestId('squares-grid');
    expect(box(0, 0)).toHaveTextContent('MM');
    expect(boxControl(0, 0)).toHaveAccessibleName(/Morgan’s Madness/);
    expect(box(0, 0)).toHaveAttribute('data-mine', 'true');
    expect(box(1, 1)).toHaveTextContent('DG');
    expect(boxControl(1, 1)).toHaveAccessibleName(/Derek’s Great Golf Guys/);
    expect(box(1, 1)).not.toHaveAttribute('data-mine');
    expect(screen.getByTestId('squares-home-team')).toHaveTextContent('Eagles');
    expect(screen.getByTestId('squares-away-team')).toHaveTextContent('Chiefs');
    expect(screen.getByTestId('squares-row-digit-0')).toHaveTextContent('?');
    expect(screen.getByTestId('squares-column-digit-9')).toHaveTextContent('?');
    expect(screen.queryByTestId('squares-tabs')).not.toBeInTheDocument();
    expect(screen.getByTestId('squares-entry-line-entry-1')).toHaveTextContent('Morgan’s MadnessYours1 of 2 boxes');
    expect(screen.queryByTestId('squares-entry-line-entry-2')).not.toBeInTheDocument();
    expect(screen.queryByTestId('squares-draw')).not.toBeInTheDocument();
    expect(screen.queryByTestId('squares-claim-for')).not.toBeInTheDocument();
  });

  it('codes a box from every entry of the contest, so a code does not change when another entry sharing it claims its first box', async () => {
    primeMocks({
      board: squaresBoardFixture({
        boxes: [{ rowIndex: 1, columnIndex: 1, contestEntryId: 'entry-2', entryName: 'Big Hitters' }],
        entries: [
          { contestEntryId: 'entry-1', entryName: 'Bay Hawks', squadId: 'squad-1', boxCount: 0, claimRefusal: null, displayPosition: null },
          { contestEntryId: 'entry-2', entryName: 'Big Hitters', squadId: 'squad-2', boxCount: 1, claimRefusal: null, displayPosition: null },
        ],
      }),
    });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    await screen.findByTestId('squares-grid');
    expect(box(1, 1)).toHaveTextContent('BHI');
  });

  it('claims an empty box for the viewer\'s own entry on a tap and shows the board the server answers with', async () => {
    primeMocks();
    const claimed = squaresBoardFixture({
      boxes: [...squaresBoardFixture().boxes, { rowIndex: 4, columnIndex: 7, contestEntryId: 'entry-1', entryName: 'Morgan’s Madness' }],
      // The API's count of each entry's boxes (#3133): the line reads it, never a recount.
      entries: squaresBoardFixture().entries.map((entry) => (entry.contestEntryId === 'entry-1' ? { ...entry, boxCount: 2 } : entry)),
    });
    claimSquaresBoxMock.mockResolvedValue({ data: claimed });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    fireEvent.click(await screen.findByTestId('squares-box-4-7'));

    await waitFor(() => expect(box(4, 7)).toHaveTextContent('MM'));
    expect(claimSquaresBoxMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { contestId: 'contest-1', rowIndex: '4', columnIndex: '7' },
      body: { contestEntryId: 'entry-1' },
    }));
    expect(screen.getByTestId('squares-entry-line-entry-1-count')).toHaveTextContent('2 of 2 boxes');
    // Each claim saves itself: the board says Saved, with no message for each box.
    await waitFor(() => expect(screen.getByTestId('squares-boxes-saved')).toHaveTextContent('Saved'));
    expect(getShownToasts()).toHaveLength(0);
  });

  it('stops saying Saved when the next box change is refused, though the claim before it was saved', async () => {
    primeMocks();
    claimSquaresBoxMock.mockResolvedValue({
      data: squaresBoardFixture({
        boxes: [...squaresBoardFixture().boxes, { rowIndex: 4, columnIndex: 7, contestEntryId: 'entry-1', entryName: 'Morgan’s Madness' }],
      }),
    });
    clearSquaresBoxMock.mockResolvedValue({
      error: { error: { code: 'SQUARES_CLAIMING_CLOSED', kind: 'CONFLICT', message: 'Claims are closed.' } },
      response: new Response(null, { status: 409 }),
    });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    fireEvent.click(await screen.findByTestId('squares-box-4-7'));
    await waitFor(() => expect(screen.getByTestId('squares-boxes-saved')).toHaveTextContent('Saved'));

    fireEvent.click(box(4, 7));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(['Row 5, column 8']));
    expect(screen.getByTestId('squares-boxes-saved')).not.toHaveTextContent('Saved');
  });

  it('sends two boxes tapped quickly one after the other, and names the second when the first took the last box the entry may hold', async () => {
    primeMocks();
    const atLimit = squaresBoardFixture({
      boxes: [...squaresBoardFixture().boxes, { rowIndex: 4, columnIndex: 7, contestEntryId: 'entry-1', entryName: 'Morgan’s Madness' }],
      entries: squaresBoardFixture().entries.map((entry) => (entry.contestEntryId === 'entry-1' ? { ...entry, boxCount: 2, claimRefusal: 'SQUARES_BOX_LIMIT_REACHED' as const } : entry)),
    });
    let answerFirst: () => void = () => undefined;
    claimSquaresBoxMock
      .mockImplementationOnce(() => new Promise((resolve) => { answerFirst = () => resolve({ data: atLimit }); }))
      .mockResolvedValueOnce({ error: { error: { code: 'SQUARES_BOX_LIMIT_REACHED', kind: 'CONFLICT', message: 'At the limit.' } }, response: new Response(null, { status: 409 }) });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    fireEvent.click(await screen.findByTestId('squares-box-4-7'));
    fireEvent.click(box(5, 5));
    await waitFor(() => expect(claimSquaresBoxMock).toHaveBeenCalledTimes(1));
    expect(within(box(5, 5)).getByTestId('pick-choice-busy-spinner')).toBeInTheDocument();

    getSquaresBoardMock.mockResolvedValue({ data: atLimit });
    answerFirst();

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(['Row 6, column 6']));
    expect(claimSquaresBoxMock).toHaveBeenCalledTimes(2);
    expect(box(4, 7)).toHaveTextContent('MM');
    expect(box(5, 5).tagName).not.toBe('BUTTON');
    expect(screen.getByTestId('squares-claim-refusal')).toBeInTheDocument();
  });

  it('says why at the box limit the API reports, where a tap clears the viewer\'s own box but no empty box can be tapped, and lets them claim again once the API says they can', async () => {
    const atLimit = squaresBoardFixture({
      maxSquaresPerEntry: 1,
      entries: squaresBoardFixture().entries.map((entry) => ({ ...entry, claimRefusal: 'SQUARES_BOX_LIMIT_REACHED' as const })),
    });
    primeMocks({ board: atLimit });
    clearSquaresBoxMock.mockResolvedValue({
      data: squaresBoardFixture({
        maxSquaresPerEntry: 1,
        boxes: atLimit.boxes.slice(1),
        entries: atLimit.entries.map((entry) => (entry.contestEntryId === 'entry-1' ? { ...entry, boxCount: 0, claimRefusal: null } : entry)),
      }),
    });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    expect(await screen.findByTestId('squares-claim-refusal')).toHaveTextContent(errorCodeMessage('SQUARES_BOX_LIMIT_REACHED'));
    expect(box(1, 1).tagName).not.toBe('BUTTON');
    expect(box(5, 5).tagName).not.toBe('BUTTON');

    fireEvent.click(box(0, 0));

    await waitFor(() => expect(screen.queryByTestId('squares-claim-refusal')).not.toBeInTheDocument());
    expect(box(0, 0)).not.toHaveTextContent('MM');
    expect(clearSquaresBoxMock).toHaveBeenCalledWith(expect.objectContaining({ path: { contestId: 'contest-1', rowIndex: '0', columnIndex: '0' } }));
    expect(box(5, 5).tagName).toBe('BUTTON');
  });

  it('names the box someone else claimed first in the app-level message and reads the grid again', async () => {
    primeMocks();
    claimSquaresBoxMock.mockResolvedValue({
      error: { error: { code: 'SQUARES_BOX_TAKEN', kind: 'CONFLICT', message: 'That box is taken.' } },
      response: new Response(null, { status: 409 }),
    });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    fireEvent.click(await screen.findByTestId('squares-box-2-2'));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(['Row 3, column 3']));
    expect(getShownToasts().at(0)?.description).toMatch(/^Someone claimed that box first\./);
    expect(screen.getByTestId('squares-boxes-saved')).not.toHaveTextContent('Saved');
    await waitFor(() => expect(getSquaresBoardMock).toHaveBeenCalledTimes(2));
  });

  it('lets a member clear only their own box, and a commissioner another member\'s too', async () => {
    primeMocks();
    const { unmount } = renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    await screen.findByTestId('squares-grid');
    expect(box(0, 0).tagName).toBe('BUTTON');
    expect(box(1, 1).tagName).not.toBe('BUTTON');

    unmount();
    primeMocks({ role: 'COMMISSIONER' });
    clearSquaresBoxMock.mockResolvedValue({ data: squaresBoardFixture() });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    await screen.findByTestId('squares-claim-for');
    fireEvent.click(box(1, 1));
    await waitFor(() => expect(clearSquaresBoxMock).toHaveBeenCalledWith(expect.objectContaining({ path: { contestId: 'contest-1', rowIndex: '1', columnIndex: '1' } })));
  });

  it('claims for a commissioner\'s own entry first, not the board\'s first, when no link names one', async () => {
    primeMocks({ role: 'COMMISSIONER' });
    claimSquaresBoxMock.mockResolvedValue({ data: squaresBoardFixture() });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    expect(await screen.findByTestId('squares-claim-for')).toHaveValue('entry-1');
    fireEvent.click(box(6, 3));
    await waitFor(() => expect(claimSquaresBoxMock).toHaveBeenCalledWith(expect.objectContaining({ body: { contestEntryId: 'entry-1' } })));
  });

  it('reads the contest\'s entries again after the numbers are drawn', async () => {
    primeMocks({ role: 'COMMISSIONER' });
    drawSquaresNumbersMock.mockResolvedValue({ data: squaresBoardFixture({ claimsOpen: false, drawOpen: false, digits: DRAWN_DIGITS }) });
    const { queryClient } = renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');
    const entriesKey = listContestEntriesQueryKey({ path: { contestId: 'contest-1' } });
    queryClient.setQueryData(entriesKey, { entries: [] });

    fireEvent.click(await screen.findByTestId('squares-draw'));
    expect(queryClient.getQueryState(entriesKey)?.isInvalidated).toBe(false);
    fireEvent.click(await screen.findByTestId('squares-draw-confirm'));

    await waitFor(() => expect(queryClient.getQueryState(entriesKey)?.isInvalidated).toBe(true));
  });

  it('claims for the entry a commissioner\'s link names (?entry=), not their own, until they choose another', async () => {
    primeMocks({ role: 'COMMISSIONER' });
    claimSquaresBoxMock.mockResolvedValue({ data: squaresBoardFixture() });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard?entry=entry-2');

    expect(await screen.findByTestId('squares-claim-for')).toHaveValue('entry-2');
    fireEvent.click(box(6, 3));
    await waitFor(() => expect(claimSquaresBoxMock).toHaveBeenCalledWith(expect.objectContaining({ body: { contestEntryId: 'entry-2' } })));
  });

  it('lets a commissioner claim a box for another entry they choose, and draw the numbers after a confirm, after which the digits show and no box can be tapped', async () => {
    primeMocks({ role: 'COMMISSIONER' });
    claimSquaresBoxMock.mockResolvedValue({ data: squaresBoardFixture() });
    const drawn = squaresBoardFixture({ claimsOpen: false, drawOpen: false, digits: DRAWN_DIGITS });
    drawSquaresNumbersMock.mockResolvedValue({ data: drawn });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    fireEvent.change(await screen.findByTestId('squares-claim-for'), { target: { value: 'entry-2' } });
    expect(screen.getByTestId('squares-entry-line-entry-2-count')).toHaveTextContent('1 of 2 boxes');
    fireEvent.click(box(6, 3));
    await waitFor(() => expect(claimSquaresBoxMock).toHaveBeenCalledWith(expect.objectContaining({ body: { contestEntryId: 'entry-2' } })));

    fireEvent.click(screen.getByTestId('squares-draw'));
    // The draw re-reads the contest, and the board under it, which the server then answers drawn.
    getSquaresBoardMock.mockResolvedValue({ data: drawn });
    fireEvent.click(await screen.findByTestId('squares-draw-confirm'));

    await waitFor(() => expect(screen.getByTestId('squares-column-digit-0')).toHaveTextContent('3'));
    expect(screen.getByTestId('squares-row-digit-9')).toHaveTextContent('9');
    expect(drawSquaresNumbersMock).toHaveBeenCalledWith(expect.objectContaining({ path: { contestId: 'contest-1' } }));
    expect(box(5, 5).tagName).not.toBe('BUTTON');
    expect(screen.queryByTestId('squares-draw')).not.toBeInTheDocument();
    expect(screen.queryByTestId('squares-entry-lines')).not.toBeInTheDocument();
  });

  it('says why a refused draw was refused inside its question, and starts clean when the commissioner cancels and asks again', async () => {
    primeMocks({ role: 'COMMISSIONER' });
    drawSquaresNumbersMock.mockResolvedValue({
      error: { error: { code: 'SQUARES_DRAW_CLOSED', kind: 'CONFLICT', message: 'The draw is closed.' } },
      response: new Response(null, { status: 409 }),
    });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    fireEvent.click(await screen.findByTestId('squares-draw'));
    fireEvent.click(await screen.findByTestId('squares-draw-confirm'));
    const dialog = screen.getByTestId('squares-draw-dialog');
    expect(await within(dialog).findByText(errorCodeMessage('SQUARES_DRAW_CLOSED'))).toBeInTheDocument();
    expect(screen.getByTestId('squares-column-digit-0')).toHaveTextContent('?');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('squares-draw-dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByTestId('squares-draw'));
    expect(await screen.findByTestId('squares-draw-dialog')).not.toHaveTextContent(errorCodeMessage('SQUARES_DRAW_CLOSED'));
  });

  it('says the board could not be loaded once asking again has failed too, and shows it when the viewer tries again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const board = squaresBoardFixture();
      primeMocks();
      getSquaresBoardMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'boom' } }, response: new Response(null, { status: 500 }) });
      renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');
      await waitFor(() => expect(getSquaresBoardMock).toHaveBeenCalled());
      await act(() => vi.advanceTimersByTimeAsync(10_000));

      const failed = await screen.findByTestId('squares-board-error');
      expect(screen.queryByTestId('squares-grid')).not.toBeInTheDocument();
      getSquaresBoardMock.mockResolvedValue({ data: board });
      fireEvent.click(within(failed).getByRole('button', { name: /try again/i }));

      expect(await screen.findByTestId('squares-grid')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the board again when the API says to, and keeps the board on screen when that read fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      primeMocks();
      getSquaresBoardMock.mockResolvedValue({ data: { ...squaresBoardFixture(), answeredAt: '2020-03-01T12:00:00.000Z', checkAgainAt: '2020-03-01T12:01:00.000Z' } });
      renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');
      await screen.findByTestId('squares-grid');

      getSquaresBoardMock.mockClear();
      getSquaresBoardMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'boom' } }, response: new Response(null, { status: 500 }) });
      await act(() => vi.advanceTimersByTimeAsync(90_000));
      expect(getSquaresBoardMock.mock.calls.length).toBeGreaterThan(1);
      expect(screen.getByTestId('squares-grid')).toBeInTheDocument();
      expect(screen.queryByTestId('squares-board-error')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes the board away when the API refuses a later read of it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      primeMocks();
      getSquaresBoardMock.mockResolvedValue({ data: { ...squaresBoardFixture(), answeredAt: '2020-03-01T12:00:00.000Z', checkAgainAt: '2020-03-01T12:01:00.000Z' } });
      renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');
      await screen.findByTestId('squares-grid');

      getSquaresBoardMock.mockResolvedValue({ error: { error: { code: 'FORBIDDEN', kind: 'NO_ACCESS', message: 'Not a member.' } }, response: new Response(null, { status: 403 }) });
      await act(() => vi.advanceTimersByTimeAsync(61_000));
      expect(await screen.findByTestId('squares-board-error')).toBeInTheDocument();
      expect(screen.queryByTestId('squares-grid')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('tells a viewer with no entry to enter first, and lets no empty box be tapped', async () => {
    primeMocks({ contest: squaresContestFixture({ myEntryIds: [] }) });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    expect(await screen.findByTestId('squares-claim-help')).toBeInTheDocument();
    expect(box(5, 5).tagName).not.toBe('BUTTON');
  });
});

describe('Squares contest leaderboard', () => {
  afterEach(() => {
    for (const mock of [getContestMock, getLeagueMock, getSquaresBoardMock]) {
      mock.mockReset();
    }
  });

  it('opens on the Winners tab once Final, listing Q1, Q2, Q3 and Final with the score, the box, and the winner with its (i), Yours and a tick on the viewer\'s, and tags a box that won twice Q1/Final', async () => {
    primeMocks({
      contest: squaresContestFixture({ status: 'COMPLETED' }),
      board: squaresBoardFixture({
        contestStatus: 'COMPLETED',
        claimsOpen: false,
        drawOpen: false,
        digits: DRAWN_DIGITS,
        game: squaresBoardGameFixture({
          status: 'COMPLETED',
          homeScore: 23,
          awayScore: 10,
          periodScores: [{ periodNumber: 1, homeScore: 3, awayScore: 0 }, { periodNumber: 2, homeScore: 10, awayScore: 1 }, { periodNumber: 3, homeScore: 17, awayScore: 7 }],
        }),
        winners: [
          { periodNumber: 1, isFinal: false, columnScore: 3, rowScore: 0, rowIndex: 0, columnIndex: 0, contestEntryId: 'entry-1', entryName: 'Morgan’s Madness' },
          { periodNumber: 2, isFinal: false, columnScore: 10, rowScore: 1, rowIndex: 1, columnIndex: 1, contestEntryId: 'entry-2', entryName: 'Derek’s Great Golf Guys' },
          { periodNumber: 3, isFinal: false, columnScore: 17, rowScore: 7, rowIndex: 7, columnIndex: 7, contestEntryId: null, entryName: null },
          { periodNumber: 4, isFinal: true, columnScore: 23, rowScore: 10, rowIndex: 0, columnIndex: 0, contestEntryId: 'entry-1', entryName: 'Morgan’s Madness' },
        ],
      }),
    });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    const winners = await screen.findByTestId('squares-winners');
    expect(['squares-winner-1', 'squares-winner-2', 'squares-winner-3', 'squares-winner-4'].map((id) => within(winners).getByTestId(id).textContent)).toEqual([
      'Q1Chiefs 0, Eagles 3Chiefs 0 · Eagles 3Morgan’s MadnessYoursWon',
      'Q2Chiefs 1, Eagles 10Chiefs 1 · Eagles 0Derek’s Great Golf Guys',
      'Q3Chiefs 7, Eagles 17Chiefs 7 · Eagles 7No winner',
      'FinalChiefs 10, Eagles 23Chiefs 0 · Eagles 3Morgan’s MadnessYoursWon',
    ]);
    expect(screen.getByTestId('squares-winner-1-won')).toBeInTheDocument();
    expect(screen.queryByTestId('squares-winner-2-won')).not.toBeInTheDocument();
    // Each winner has its (i) for its team; a box nobody held has none.
    expect(within(screen.getByTestId('squares-winner-1')).getByRole('button', { name: 'About Morgan’s Madness' })).toBeInTheDocument();
    expect(within(screen.getByTestId('squares-winner-3')).queryByRole('button')).not.toBeInTheDocument();
    expect(box(0, 0)).toHaveAttribute('data-winner', 'true');
    expect(box(0, 0)).toHaveTextContent('MMQ1/F');
    expect(boxControl(0, 0)).toHaveAccessibleName(/won Q1, Final/);
    expect(box(7, 7)).toHaveAttribute('data-winner', 'true');
    expect(box(7, 7)).toHaveTextContent('Q3');
    expect(box(5, 5)).not.toHaveAttribute('data-winner');
    expect(screen.queryByTestId('squares-standings-table')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-leaderboard-settled-note')).toBeInTheDocument();
  });

  it('opens on the Winners tab once the board\'s own Game of a series is decided, while the series is still being played', async () => {
    const gameThree = { ...squaresBoardGameFixture({ status: 'COMPLETED' }), id: 'game-1-g3', gameNumber: 3 };
    primeMocks({
      contest: squaresContestFixture({ status: 'ACTIVE' }),
      board: squaresBoardFixture({
        contestStatus: 'ACTIVE',
        claimsOpen: false,
        drawOpen: false,
        digits: DRAWN_DIGITS,
        game: gameThree,
      }),
    });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    expect(await screen.findByTestId('squares-winners')).toBeInTheDocument();
    expect(screen.queryByTestId('squares-score-table')).not.toBeInTheDocument();
  });

  it('shows a dash for the score of a won moment the Game no longer shows, and the box\'s numbers from the draw', async () => {
    primeMocks({
      contest: squaresContestFixture({ status: 'COMPLETED' }),
      board: squaresBoardFixture({
        contestStatus: 'COMPLETED',
        claimsOpen: false,
        drawOpen: false,
        digits: DRAWN_DIGITS,
        game: squaresBoardGameFixture({ status: 'COMPLETED' }),
        winners: [{ periodNumber: 1, isFinal: false, columnScore: null, rowScore: null, rowIndex: 1, columnIndex: 1, contestEntryId: 'entry-2', entryName: 'Derek’s Great Golf Guys' }],
      }),
    });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    expect(within(await screen.findByTestId('squares-winners')).getByTestId('squares-winner-1')).toHaveTextContent(/^Q1–Chiefs 1 · Eagles 0Derek’s Great Golf Guys$/);
  });

  it('opens on the Score tab while the game is played, with each quarter\'s points and the live one tinted, and marks the box winning now and its row and column', async () => {
    primeMocks({
      contest: squaresContestFixture({ status: 'ACTIVE' }),
      board: squaresBoardFixture({
        contestStatus: 'ACTIVE',
        claimsOpen: false,
        drawOpen: false,
        digits: DRAWN_DIGITS,
        game: squaresBoardGameFixture({
          status: 'IN_PROGRESS',
          homeScore: 10,
          awayScore: 17,
          periodScores: [{ periodNumber: 1, homeScore: 3, awayScore: 7 }, { periodNumber: 2, homeScore: 10, awayScore: 14 }],
        }),
        // As the API reads them from the Game: Chiefs 17, Eagles 10 in Q3.
        scoreLines: { row: { periods: [7, 7, 3, null], total: 17 }, column: { periods: [3, 7, 0, null], total: 10 }, livePeriodNumber: 3 },
        liveBox: { periodNumber: 3, rowIndex: 7, columnIndex: 1 },
        boxes: [
          { rowIndex: 7, columnIndex: 1, contestEntryId: 'entry-2', entryName: 'Derek’s Great Golf Guys' },
          { rowIndex: 7, columnIndex: 0, contestEntryId: 'entry-1', entryName: 'Morgan’s Madness' },
        ],
        winners: [
          { periodNumber: 1, isFinal: false, columnScore: 3, rowScore: 7, rowIndex: 7, columnIndex: 0, contestEntryId: 'entry-1', entryName: 'Morgan’s Madness' },
          { periodNumber: 2, isFinal: false, columnScore: 10, rowScore: 14, rowIndex: 4, columnIndex: 1, contestEntryId: null, entryName: null },
        ],
      }),
    });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    expect(await screen.findByTestId('squares-score-table')).toBeInTheDocument();
    expect(screen.queryByTestId('squares-winners')).not.toBeInTheDocument();
    expect(screen.getByTestId('squares-score-away')).toHaveTextContent(/^Chiefs773–17$/);
    expect(screen.getByTestId('squares-score-home')).toHaveTextContent(/^Eagles370–10$/);
    expect(screen.getByTestId('squares-score-head-3')).toHaveAttribute('data-live', 'true');
    expect(screen.getByTestId('squares-score-head-2')).not.toHaveAttribute('data-live');
    expect(box(7, 1)).toHaveAttribute('data-now', 'true');
    expect(box(7, 1)).toHaveTextContent('DGNow');
    expect(boxControl(7, 1)).toHaveAccessibleName(/winning now/);
    expect(box(7, 0)).toHaveTextContent('MMQ1');
    expect(box(7, 0)).not.toHaveAttribute('data-now');
    expect(screen.getByTestId('squares-row-digit-7')).toHaveClass('bg-done/20');
    expect(screen.getByTestId('squares-column-digit-1')).toHaveClass('bg-done/20');
    expect(screen.getByTestId('squares-row-digit-6')).not.toHaveClass('bg-done/20');

    fireEvent.click(screen.getByTestId('squares-tab-winners'));
    expect(await screen.findByTestId('squares-winners')).toHaveTextContent('Q1Chiefs 7, Eagles 3');
  });

  it('shades the boxes of the entry a link names (?entry=) as the viewer\'s own are, and scrolls to the board', async () => {
    const scrolled: Element[] = [];
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function scrollIntoView(this: Element) {
      scrolled.push(this);
    });
    primeMocks({ contest: squaresContestFixture({ status: 'ACTIVE', myEntryIds: ['entry-1'] }), board: squaresBoardFixture({ contestStatus: 'ACTIVE', claimsOpen: false, drawOpen: false }) });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard?entry=entry-2');

    await screen.findByTestId('squares-grid');
    expect(box(1, 1)).toHaveAttribute('data-linked', 'true');
    expect(box(1, 1)).not.toHaveAttribute('data-mine');
    expect(box(0, 0)).not.toHaveAttribute('data-linked');
    expect(scrolled).toEqual([screen.getByTestId('squares-grid')]);
    scroll.mockRestore();
  });

  it('shades no boxes and scrolls nowhere for an entry id the board doesn\'t hold', async () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => undefined);
    primeMocks({ contest: squaresContestFixture({ status: 'ACTIVE', myEntryIds: ['entry-1'] }), board: squaresBoardFixture({ contestStatus: 'ACTIVE', claimsOpen: false, drawOpen: false }) });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard?entry=entry-9');

    await screen.findByTestId('squares-grid');
    expect(screen.queryAllByTestId(/^squares-box-/).some((each) => each.hasAttribute('data-linked'))).toBe(false);
    expect(scroll).not.toHaveBeenCalled();
    scroll.mockRestore();
  });

  it('marks no box as the viewer\'s own when the contest names no entries of theirs', async () => {
    primeMocks({ contest: squaresContestFixture({ status: 'ACTIVE', myEntryIds: [] }), board: squaresBoardFixture({ contestStatus: 'ACTIVE', claimsOpen: false, drawOpen: false }) });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    await screen.findByTestId('squares-grid');
    // entry-1 claimed this box; with myEntryIds naming it the box is marked as the viewer's.
    expect(box(0, 0)).not.toHaveAttribute('data-mine');
    expect(screen.queryAllByTestId(/^squares-box-/).some((each) => each.hasAttribute('data-mine'))).toBe(false);
  });

  it('shows a box\'s full entry name and its numbers on a tap once the numbers are drawn', async () => {
    primeMocks({
      board: squaresBoardFixture({ claimsOpen: false, drawOpen: false, digits: DRAWN_DIGITS }),
    });
    renderPage('/league/BIGDAWGS/contests/contest-1/leaderboard');

    fireEvent.click(await screen.findByTestId('squares-box-1-1-peek'));
    const callout = await screen.findByTestId('squares-box-1-1-peek-callout');
    expect(callout).toHaveTextContent('Derek’s Great Golf Guys');
    expect(callout).toHaveTextContent('Chiefs 1 · Eagles 0');
  });
});
