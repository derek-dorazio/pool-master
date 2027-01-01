import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { apiMockResult, bindApiMocks, type ApiMockResult } from '@/test/msw-api';
import { eventRoundsResponse, TOURNAMENT_ROUND_SLOTS } from './test/round-slots';
import { coverageOfEvents } from './test/covered-slots';
import { Sport, SportEventStatus } from '@poolmaster/contract';
import type { ContestEntryStandingSummaryDto, ErrorEnvelope } from '@/lib/api';
import { rosterPicks, standingWith } from './test/entry-standing-fixtures';
import { sportPlay } from '@/test/sport-play';
import { AuthProvider } from '@/features/auth/auth-provider';
import {
  apiSuccess,
  buildCurrentUser,
  buildLeague,
  buildLeagueMembership,
  buildLeagueSquadMember,
  getLeagueByCodeData,
} from '@/features/leagues/test/fixtures';
import { ContestLeaderboardPage } from './contest-leaderboard-page';

const {
  getContestMock,
  getContestStatusMock,
  getCurrentUserMock,
  getContestEntryStandingMock,
  getContestLeaderboardMock,
  getEventMock,
  getLeagueMock,
  listEventRoundsMock,
  mockLogger,
  refreshTokenMock,
} = vi.hoisted(() => {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn(),
  };

  logger.child.mockImplementation(() => logger);

  return {
    getContestMock: vi.fn(),
    getContestStatusMock: vi.fn(),
    getCurrentUserMock: vi.fn(),
    getContestEntryStandingMock: vi.fn(),
    getContestLeaderboardMock: vi.fn(),
    getEventMock: vi.fn(),
    getLeagueMock: vi.fn(),
    listEventRoundsMock: vi.fn(),
    mockLogger: logger,
    refreshTokenMock: vi.fn(),
  };
});

/** The contest's status as its board answers it, for a board that names none: the status the contest is primed with. */
let contestStatusOnBoard: ContestStatusFixture = 'ACTIVE';

/** A board as the API answers it: a live one asks to be read again in 30 seconds, a final one never. */
function asAnswered(read: ApiMockResult | undefined): ApiMockResult | undefined {
  if (typeof read?.data !== 'object' || read.data === null) return read;
  const board = { contestStatus: contestStatusOnBoard, ...read.data };
  return { ...read, data: { answeredAt: '2026-04-11T18:00:00.000Z', checkAgainAt: board.contestStatus === 'ACTIVE' ? '2026-04-11T18:00:30.000Z' : null, ...board } };
}

bindApiMocks({
  getContest: getContestMock,
  getContestStatus: getContestStatusMock,
  getUser: getCurrentUserMock,
  getContestEntryStanding: getContestEntryStandingMock,
  getContestLeaderboard: vi.fn(async (options: Record<string, unknown>) => asAnswered(apiMockResult(await getContestLeaderboardMock(options)))),
  getEvent: getEventMock,
  getLeague: getLeagueMock,
  listEventRounds: listEventRoundsMock,
  refreshToken: refreshTokenMock,
});

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

/** The page's address and how it last moved, so a test can tell a replace from a push. */
function AddressProbe() {
  const location = useLocation();
  return <div data-testid="address">{`${location.search}|${useNavigationType()}`}</div>;
}

function renderLeaderboard(search = '', queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } })) {
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
      <MemoryRouter
        initialEntries={[{ pathname: '/league/BIGDAWGS/contests/contest-1', search }]}
      >
        <Routes>
          <Route
            element={<><ContestLeaderboardPage /><AddressProbe /></>}
            path="/league/:leagueCode/contests/:contestId"
          />
          <Route
            element={<div data-testid="contest-entry-page" />}
            path="/league/:leagueCode/contests/:contestId/entries/:entryId"
          />
        </Routes>
      </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

type ContestStatusFixture = 'OPEN' | 'ACTIVE' | 'COMPLETED';

function contestResponse(status: ContestStatusFixture, myEntryIds: string[] = []) {
  const sportEvents = [{
    sportEventId: 'event-1',
    name: 'The Masters',
    weekName: null,
    startDate: '2026-04-09T12:00:00.000Z',
    endDate: null,
    tierSetSeasonSlotId: null,
    ...sportPlay(Sport.GOLF),
    status: status === 'OPEN' ? 'SCHEDULED' as const : status === 'ACTIVE' ? 'IN_PROGRESS' as const : 'COMPLETED' as const,
  }];
  return {
    data: {
      contest: {
        id: 'contest-1',
        name: 'Masters Pick 6',
        status,
        contestType: 'TIERED',
        leagueId: 'league-1',
        sport: 'GOLF',
        entryCount: 1,
        myEntryIds,
        endsAt: '2026-04-14T23:00:00.000Z',
        updatedAt: '2026-04-01T00:00:00.000Z',
        sportEvents,
        ...coverageOfEvents({ sportEvents }, new Date('2026-04-01T00:00:00.000Z')),
      },
    },
  };
}

/** The status check's answer for that contest, asking to be asked again `againInMs` later. */
function contestStatusResponse(status: ContestStatusFixture, againInMs: number | null = null) {
  const { contest } = contestResponse(status).data;
  const answeredAt = Date.parse('2026-04-08T12:00:00.000Z');
  return {
    data: {
      contestStatus: {
        contestId: contest.id, status, locksAt: null, startsAt: null, drawnAt: null, updatedAt: contest.updatedAt,
        answeredAt: new Date(answeredAt).toISOString(),
        checkAgainAt: againInMs === null ? null : new Date(answeredAt + againInMs).toISOString(),
      },
    },
  };
}

/** A contest's event as the board lists it. */
function boardEvent({ sportEventId, name, weekName, startDate, status }: { sportEventId: string; name: string; weekName: null; startDate: string; status: SportEventStatus }, isRevealed = true) {
  return { sportEventId, name, weekName, startDate, status, isRevealed };
}

/** One row of the board, `n`th in place, on its own team (`squad-n`). */
function row(n: number, overrides: Partial<ContestEntryStandingSummaryDto> = {}): ContestEntryStandingSummaryDto {
  return {
    id: `entry-${String(n)}`,
    name: `Team ${String(n)} Entry 1`,
    squad: { id: `squad-${String(n)}`, name: `Team ${String(n)}` },
    position: n,
    tied: false,
    displayPosition: String(n),
    podiumPlace: null,
    totalText: String(n - 10),
    standing: { kind: 'ROSTER' },
    ...overrides,
  };
}

/** The leaderboard read, with the entry's total and the contest's status as parameters so two reads can differ. */
function leaderboardResponse(totalText = '-5', contestStatus?: ContestStatusFixture) {
  return {
    data: {
      ...(contestStatus ? { contestStatus } : {}),
      contestId: 'contest-1',
      sportEventId: 'event-1',
      events: contestResponse(contestStatus ?? 'ACTIVE').data.contest.sportEvents.map((event) => boardEvent(event)),
      standsLevel: false,
      countingRule: { type: 'BEST_N', count: 4, pickCount: 6 as number | null },
      currentRound: null,
      entries: [row(1, { name: 'Birdie Hunters Entry 1', squad: { id: 'squad-1', name: 'Birdie Hunters' }, tied: true, displayPosition: 'T1', totalText })],
    },
  };
}

/** The default read plus a second entry, so opening one can be told apart from opening all. */
function leaderboardWithTwoEntries() {
  const base = leaderboardResponse().data;
  return { ...base, entries: [...base.entries, row(2, { name: 'Chalk Talk', squad: { id: 'squad-2', name: 'Eagle Eyes' } })] };
}

/** `count` entries, ranked in order, each on its own team (`squad-N`). */
function leaderboardWithEntries(count: number) {
  return { ...leaderboardResponse().data, entries: Array.from({ length: count }, (_, index) => row(index + 1)) };
}

/** entry-`n`'s row as its own read opens it. */
const openedRow = (entryId: string, overrides: Parameters<typeof standingWith>[1] = {}) => ({ data: standingWith(rosterPicks(), { id: entryId, contestSeasonSlotId: 'slot-1', ...overrides }) });

/** That opened rows were read once in all: `entryId`'s, in the slot. */
function expectOneRowRead(entryId: string, contestSeasonSlotId: string | undefined) {
  expect(getContestEntryStandingMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: { contestId: 'contest-1', entryId }, query: { contestSeasonSlotId } }));
}

function primeMocks(opts?: {
  contestStatus?: ContestStatusFixture;
  leaderboard?: Record<string, unknown>;
  leaderboardError?: ErrorEnvelope['error'];
  /** The viewer's team (Birdie Hunters, which holds entry-1, unless a test says otherwise), and its entries in this contest. */
  mySquadId?: string | null;
  myEntryIds?: string[];
}) {
  getContestMock.mockReset();
  getContestLeaderboardMock.mockReset();
  listEventRoundsMock.mockReset();
  getContestEntryStandingMock.mockReset().mockImplementation(({ path }: { path: { entryId: string } }) => Promise.resolve(openedRow(path.entryId)));
  contestStatusOnBoard = opts?.contestStatus ?? 'ACTIVE';
  getContestMock.mockResolvedValue(contestResponse(contestStatusOnBoard, opts?.myEntryIds));
  getContestStatusMock.mockReset().mockResolvedValue(contestStatusResponse(contestStatusOnBoard));
  getCurrentUserMock.mockResolvedValue(apiSuccess({ user: buildCurrentUser() }));
  refreshTokenMock.mockResolvedValue({ data: null });
  const mySquadId = opts?.mySquadId === undefined ? 'squad-1' : opts.mySquadId;
  getLeagueMock.mockResolvedValue(apiSuccess(getLeagueByCodeData(buildLeague(), {
    membership: buildLeagueMembership({ role: 'MEMBER' }),
    squadMembership: mySquadId ? buildLeagueSquadMember({ squadId: mySquadId }) : null,
  })));

  if (opts?.leaderboardError) {
    getContestLeaderboardMock.mockResolvedValue({
      error: { error: opts.leaderboardError },
      response: { status: 400 },
    });
    return;
  }

  getContestLeaderboardMock.mockResolvedValue(
    opts?.leaderboard ? { data: opts.leaderboard } : leaderboardResponse(),
  );
}

describe('ContestLeaderboardPage', () => {
  it('holds a placeholder header with no tab row while the contest loads, since a contest page has no tabs', async () => {
    primeMocks();
    getContestMock.mockReturnValue(new Promise(() => {}));

    renderLeaderboard();

    expect(await screen.findByTestId('contest-leaderboard-pending-header')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByTestId('contest-leaderboard-pending-header-tabs')).not.toBeInTheDocument();
  });







  it('puts a roster board in the shared section titled Standings, the same frame as every other format', async () => {
    primeMocks();

    renderLeaderboard();

    const section = await screen.findByRole('region', { name: 'Standings' });
    expect(within(section).getByTestId('contest-leaderboard-entries')).toBeInTheDocument();
    expect(within(section).getByTestId('contest-leaderboard-search')).toBeInTheDocument();
  });











  it('lists each entry as its place, name and total alone, the viewer\'s own closed too, reading no entry\'s picks', async () => {
    primeMocks({ leaderboard: leaderboardWithTwoEntries() });

    renderLeaderboard();

    expect(await screen.findByTestId('contest-leaderboard-position-entry-1')).toHaveTextContent('T1');
    expect(screen.getByTestId('contest-leaderboard-total-entry-1')).toHaveTextContent('-5');
    expect(await within(screen.getByTestId('contest-leaderboard-entry-entry-1')).findByText('Yours')).toBeInTheDocument();
    for (const entryId of ['entry-1', 'entry-2']) {
      expect(screen.getByTestId(`contest-leaderboard-entry-toggle-${entryId}`)).toHaveAttribute('aria-expanded', 'false');
    }
    expect(getContestEntryStandingMock).not.toHaveBeenCalled();
  });

  it('reads the one entry\'s picks when its row is opened, in the slot on screen, and shows them until it is closed', async () => {
    primeMocks({ leaderboard: leaderboardWithTwoEntries() });

    renderLeaderboard();
    const toggle = await screen.findByTestId('contest-leaderboard-entry-toggle-entry-2');
    fireEvent.click(toggle);

    expect(await screen.findByTestId('contest-leaderboard-pick-entry-2-pick-1')).toHaveTextContent('Scottie Scheffler');
    expectOneRowRead('entry-2', contestResponse('ACTIVE').data.contest.coveredSlots[0]?.contestSeasonSlotId);
    // One event: its place there is the contest's, already on the row.
    expect(screen.queryByTestId('leaderboard-row-slot-entry-2')).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('contest-leaderboard-pick-entry-2-pick-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-leaderboard-total-entry-2')).toHaveTextContent('-8');
  });

  it('links an opened entry to its own page, whose address names the entry, and a closed one to nothing', async () => {
    primeMocks({ leaderboard: leaderboardWithTwoEntries() });

    renderLeaderboard();
    fireEvent.click(await screen.findByTestId('contest-leaderboard-entry-toggle-entry-2'));

    expect(screen.getByTestId('contest-leaderboard-entry-page-entry-2')).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-1/entries/entry-2');
    expect(screen.queryByTestId('contest-leaderboard-entry-page-entry-1')).not.toBeInTheDocument();
  });

  it('says so in the row alone when its picks cannot be read, and reads them again from Try again', async () => {
    primeMocks();
    // The read and the three times it is asked again by itself.
    for (let read = 0; read < 4; read += 1) getContestEntryStandingMock.mockResolvedValueOnce({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down.' } }, response: { status: 500 } });

    renderLeaderboard();
    fireEvent.click(await screen.findByTestId('contest-leaderboard-entry-toggle-entry-1'));

    const failure = await screen.findByTestId('leaderboard-row-error-entry-1');
    expect(screen.getByTestId('contest-leaderboard-total-entry-1')).toHaveTextContent('-5');
    fireEvent.click(within(failure).getByRole('button'));

    expect(await screen.findByTestId('contest-leaderboard-pick-entry-1-pick-1')).toBeInTheDocument();
  });

  it('keeps an opened entry open across a live poll', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      primeMocks({ contestStatus: 'ACTIVE' });
      renderLeaderboard();
      fireEvent.click(await screen.findByTestId('contest-leaderboard-entry-toggle-entry-1'));
      await screen.findByTestId('contest-leaderboard-pick-entry-1-pick-1');
      const callsBefore = getContestLeaderboardMock.mock.calls.length;

      await vi.advanceTimersByTimeAsync(30_000);
      expect(getContestLeaderboardMock.mock.calls.length).toBeGreaterThan(callsBefore);
      expect(screen.getByTestId('contest-leaderboard-pick-entry-1-pick-1')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['states how many picks count once in the header, of the full entry the API names', { count: 4, pickCount: 6 }, 'Best 4 of 6 golfers count'],
    ['states no rule when the full entry\'s size is not known yet, rather than guess at it', { count: 4, pickCount: null }, null],
    ['states no rule when every pick counts', { count: 2, pickCount: 2 }, null],
  ])('%s', async (_, rule, words) => {
    primeMocks({ leaderboard: { ...leaderboardResponse().data, countingRule: { type: 'BEST_N', ...rule } } });

    renderLeaderboard();

    await screen.findByTestId('contest-leaderboard-position-entry-1');
    expect(screen.queryByTestId('contest-leaderboard-header-meta')?.textContent ?? null).toBe(words);
  });

  it('states the counting rule of players in a contest that picks players, though the sport\'s competitors are teams', async () => {
    primeMocks();
    const { data: { contest } } = contestResponse('ACTIVE');
    getContestMock.mockResolvedValue({ data: { contest: { ...contest, contestType: 'CLUTCH_CARD', sport: 'FOOTBALL', picksPlayers: true } } });

    renderLeaderboard();

    expect(await screen.findByTestId('contest-leaderboard-header-meta')).toHaveTextContent('Best 4 of 6 players count');
  });

  it('keeps loading, never saying "Round 2", until the names of the round it is on have loaded', async () => {
    primeMocks({ leaderboard: { ...leaderboardResponse().data, currentRound: { roundNumber: 2, isComplete: true } } });
    let answer: (value: unknown) => void = () => undefined;
    listEventRoundsMock.mockReturnValue(new Promise((resolve) => { answer = resolve; }));

    renderLeaderboard();

    await waitFor(() => expect(listEventRoundsMock).toHaveBeenCalled());
    expect(screen.queryByTestId('contest-leaderboard-round-cue')).not.toBeInTheDocument();
    answer(eventRoundsResponse('event-1', TOURNAMENT_ROUND_SLOTS));

    expect(await screen.findByTestId('contest-leaderboard-round-cue')).toHaveTextContent('Round of 32');
  });

  it('names the round by its number when its name cannot be read, rather than loading for ever', async () => {
    primeMocks({ leaderboard: { ...leaderboardResponse().data, currentRound: { roundNumber: 2, isComplete: false } } });
    listEventRoundsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'rounds unavailable' } } });

    renderLeaderboard();

    expect(await screen.findByTestId('contest-leaderboard-round-cue')).toHaveTextContent('Round 2 — In Progress');
  });

  it('shows no round cue, and reads no round names, for a board that says no round', async () => {
    primeMocks();

    renderLeaderboard();

    await screen.findByTestId('contest-leaderboard-position-entry-1');
    expect(screen.queryByTestId('contest-leaderboard-round-cue')).not.toBeInTheDocument();
    expect(listEventRoundsMock).not.toHaveBeenCalled();
  });

  it('says No entries in one line rather than rendering an empty table when nobody entered', async () => {
    primeMocks({ leaderboard: { ...leaderboardResponse().data, entries: [] } });

    renderLeaderboard();

    expect(await screen.findByText('No entries.')).toBeInTheDocument();
  });

  it('names each entry alone on its bar with an (i) for its team, and opening the (i) leaves the row as it was', async () => {
    primeMocks({ leaderboard: leaderboardWithTwoEntries() });

    renderLeaderboard();

    const bar = await screen.findByTestId('contest-leaderboard-entry-entry-2');
    expect(bar).toHaveTextContent('Chalk Talk');
    expect(bar).not.toHaveTextContent('Eagle Eyes');
    fireEvent.click(within(bar).getByRole('button', { name: 'About Chalk Talk' }));

    expect(screen.getByTestId('contest-leaderboard-entry-toggle-entry-2')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('contest-leaderboard-entry-peek-entry-2-callout')).toBeInTheDocument();
  });












  it('shows the current-round cue the response it already fetched names', async () => {
    primeMocks({ leaderboard: { ...leaderboardResponse().data, currentRound: { roundNumber: 2, isComplete: false } } });

    renderLeaderboard();

    expect(await screen.findByTestId('contest-leaderboard-round-cue'))
      .toHaveTextContent('Round 2 — In Progress');
  });




  it('explains that picks are not revealed yet instead of showing a bare failure', async () => {
    primeMocks({
      leaderboardError: {
        code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN',
        kind: 'CONFLICT', message: 'Picks are hidden.',
      },
    });

    renderLeaderboard();

    expect(await screen.findByText(/Scores appear once picks are revealed/)).toBeInTheDocument();
  });

  it('explains a league-membership refusal in the viewer\'s terms', async () => {
    primeMocks({
      leaderboardError: {
        code: 'LEAGUE_MEMBERSHIP_REQUIRED',
        kind: 'NO_ACCESS', message: 'Active league membership required.',
      },
    });

    renderLeaderboard();

    expect(await screen.findByText(/Only members of this league/)).toBeInTheDocument();
  });

  it('notes the frozen result on a settled contest, where it can disagree with live scores', async () => {
    primeMocks({ contestStatus: 'COMPLETED' });

    renderLeaderboard();

    fireEvent.click(await screen.findByTestId('contest-leaderboard-settled-note'));
    expect(await screen.findByTestId('contest-leaderboard-settled-note-card')).toHaveTextContent(
      'Entry standings are frozen at settlement',
    );
  });

  it('says the settled note\'s live scores are the picks\', never a "team" score that could read as a member\'s team', async () => {
    primeMocks({ contestStatus: 'COMPLETED' });

    renderLeaderboard();

    fireEvent.click(await screen.findByTestId('contest-leaderboard-settled-note'));
    const note = await screen.findByTestId('contest-leaderboard-settled-note-card');
    expect(note).toHaveTextContent("each pick's score shows current event data and can differ after a late score correction.");
    expect(note).not.toHaveTextContent(/team/i);
  });

  it('opens a settled contest on its winners banner, the leader named with their total', async () => {
    primeMocks({ contestStatus: 'COMPLETED' });

    renderLeaderboard();

    expect(await screen.findByTestId('contest-winners-winner-names')).toHaveTextContent('Birdie Hunters Entry 1');
  });

  it('shows no winners banner while the contest is live', async () => {
    primeMocks({ contestStatus: 'ACTIVE' });

    renderLeaderboard();

    await screen.findByTestId('contest-leaderboard-position-entry-1');
    expect(screen.queryByTestId('contest-winners')).not.toBeInTheDocument();
  });

  it('labels a live contest "Live" in the live colour beside its name', async () => {
    primeMocks({ contestStatus: 'ACTIVE' });

    renderLeaderboard();

    await screen.findByRole('heading', { name: 'Masters Pick 6' });
    expect(screen.getByText('Live')).toHaveClass('shadow-[var(--shadow-red-pulse)]');
    expect(screen.queryByText('ACTIVE')).not.toBeInTheDocument();
  });

  it('labels a settled contest "Final" in its own final colour beside its name', async () => {
    primeMocks({ contestStatus: 'COMPLETED' });

    renderLeaderboard();

    await screen.findByRole('heading', { name: 'Masters Pick 6' });
    expect(screen.getByText('Final')).toHaveClass('bg-[var(--status-final-surface)]');
  });

  it('does not note a frozen result while the contest is live', async () => {
    primeMocks({ contestStatus: 'ACTIVE' });

    renderLeaderboard();

    await screen.findByTestId('contest-leaderboard-position-entry-1');
    expect(screen.queryByTestId('contest-leaderboard-settled-note')).not.toBeInTheDocument();
  });

  it('reads a live board again when its answer says to, and a final one never', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      primeMocks({ contestStatus: 'ACTIVE' });
      const { unmount } = renderLeaderboard();
      await screen.findByTestId('contest-leaderboard-position-entry-1');
      const liveCallsBefore = getContestLeaderboardMock.mock.calls.length;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(getContestLeaderboardMock.mock.calls.length).toBeGreaterThan(liveCallsBefore);
      unmount();

      primeMocks({ contestStatus: 'COMPLETED' });
      getContestLeaderboardMock.mockClear();
      renderLeaderboard();
      await screen.findByTestId('contest-leaderboard-position-entry-1');
      const settledCallsBefore = getContestLeaderboardMock.mock.calls.length;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(getContestLeaderboardMock.mock.calls.length).toBe(settledCallsBefore);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts polling the leaderboard without a reload when an open contest goes live', async () => {
    // #362, #4095 — the page checks the contest's status when the API says to, so one opened
    // before play notices the event start and begins the live poll on its own.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      primeMocks({ contestStatus: 'ACTIVE' });
      getContestMock.mockResolvedValueOnce(contestResponse('OPEN'));
      getContestStatusMock.mockResolvedValueOnce(contestStatusResponse('OPEN', 30_000));
      getContestLeaderboardMock.mockResolvedValueOnce(leaderboardResponse('-5', 'OPEN'));
      renderLeaderboard();
      await screen.findByText('Birdie Hunters Entry 1');
      expect(getContestMock).toHaveBeenCalledTimes(1);
      const callsWhileOpen = getContestLeaderboardMock.mock.calls.length;

      // The check that sees ACTIVE reads the contest, which reads the leaderboard straight away, not one interval on.
      await vi.advanceTimersByTimeAsync(30_000);
      const callsOnceLive = getContestLeaderboardMock.mock.calls.length;
      expect(callsOnceLive).toBeGreaterThan(callsWhileOpen);

      await vi.advanceTimersByTimeAsync(30_000);
      expect(getContestLeaderboardMock.mock.calls.length).toBeGreaterThan(callsOnceLive);
    } finally {
      vi.useRealTimers();
    }
  });

  it('replaces the picks-hidden message with the live leaderboard without a reload when play starts', async () => {
    // #362 — a page opened while the contest is still open is refused by the leaderboard read.
    // Once a status check sees it go live, the leaderboard is read again and the entries render.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      primeMocks({ contestStatus: 'ACTIVE' });
      getContestMock.mockResolvedValueOnce(contestResponse('OPEN'));
      getContestStatusMock.mockResolvedValueOnce(contestStatusResponse('OPEN', 30_000));
      getContestLeaderboardMock.mockResolvedValueOnce({
        error: {
          error: { code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN', kind: 'CONFLICT', message: 'Picks are hidden.' },
        },
        response: { status: 400 },
      });
      renderLeaderboard();
      expect(await screen.findByText(/Scores appear once picks are revealed/)).toBeInTheDocument();

      await vi.advanceTimersByTimeAsync(30_000);
      expect(await screen.findByText('Birdie Hunters Entry 1')).toBeInTheDocument();
      expect(screen.queryByText(/Scores appear once picks are revealed/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the settled note and stops polling without a reload when a live contest settles', async () => {
    // #362, #4095 — the page left open through settlement picks up COMPLETED from its board and freezes.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      primeMocks({ contestStatus: 'COMPLETED' });
      getContestMock.mockResolvedValueOnce(contestResponse('ACTIVE'));
      getContestStatusMock.mockResolvedValue(contestStatusResponse('ACTIVE'));
      getContestLeaderboardMock.mockResolvedValueOnce(leaderboardResponse('-5', 'ACTIVE'));
      renderLeaderboard();
      await screen.findByText('Birdie Hunters Entry 1');
      expect(screen.queryByTestId('contest-leaderboard-settled-note')).not.toBeInTheDocument();

      await vi.advanceTimersByTimeAsync(30_000);
      expect(await screen.findByTestId('contest-leaderboard-settled-note')).toBeInTheDocument();

      const leaderboardCallsOnceSettled = getContestLeaderboardMock.mock.calls.length;
      const contestCallsOnceSettled = getContestMock.mock.calls.length;
      await vi.advanceTimersByTimeAsync(90_000);
      expect(getContestLeaderboardMock.mock.calls.length).toBe(leaderboardCallsOnceSettled);
      expect(getContestMock.mock.calls.length).toBe(contestCallsOnceSettled);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the final standings once at settlement, even when the last scores land between polls', async () => {
    // #362 review, #4095 — the final round lands, and the contest settles, between two leaderboard
    // polls. The next one says the contest is final, so the page reads the contest, whose poll of
    // the leaderboard stops there, over the final standings and never those before the last round.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      primeMocks({ contestStatus: 'ACTIVE' });
      const settlesAt = Date.now() + 45_000;
      getContestMock.mockImplementation(() =>
        Promise.resolve(contestResponse(Date.now() >= settlesAt ? 'COMPLETED' : 'ACTIVE')));
      getContestLeaderboardMock.mockImplementation(() =>
        Promise.resolve(Date.now() >= settlesAt ? leaderboardResponse('-12', 'COMPLETED') : leaderboardResponse('-4', 'ACTIVE')));
      renderLeaderboard();
      expect(await screen.findByText('Birdie Hunters Entry 1')).toBeInTheDocument();
      expect(screen.getByText('-4')).toBeInTheDocument();

      await vi.advanceTimersByTimeAsync(90_000);
      expect(await screen.findByTestId('contest-leaderboard-settled-note')).toBeInTheDocument();
      expect(await screen.findByTestId('contest-leaderboard-total-entry-1')).toHaveTextContent('-12');
      expect(screen.queryByText('-4')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows no Entries / Leaderboard / My entry tabs: the contest page is the leaderboard once live', async () => {
    primeMocks();

    renderLeaderboard();

    await screen.findByTestId('contest-leaderboard-entry-entry-1');
    expect(screen.queryByTestId('contest-menu-leaderboard')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-menu-entries')).not.toBeInTheDocument();
  });

  /**
   * The API's answers (#3173): the whole board, and for a read narrowed by `mine` or `search` the
   * entries `answerOf` names, as the API answers them. The page renders what comes back: these
   * canned answers stand in for the API's narrowing, which its own tests prove.
   */
  function primeNarrowedAnswers(board: { entries: Array<{ id: string }> }, answerOf: (query: { mine?: string; search?: string }) => string[]) {
    getContestLeaderboardMock.mockImplementation((options: unknown) => {
      const query = narrowingOf(options);
      if (query.mine === undefined && query.search === undefined) return Promise.resolve({ data: board });
      const shown = answerOf(query);
      return Promise.resolve({ data: { ...board, entries: board.entries.filter((entry) => shown.includes(entry.id)) } });
    });
  }

  /** A leaderboard read's `mine` and `search`, as the request's query string carries them. */
  function narrowingOf(options: unknown): { mine?: string; search?: string } {
    const query: unknown = typeof options === 'object' && options !== null && 'query' in options ? options.query : null;
    const fields = new Map<string, unknown>(typeof query === 'object' && query !== null ? Object.entries(query) : []);
    const text = (key: string) => {
      const value = fields.get(key);
      return typeof value === 'string' ? value : undefined;
    };
    return { mine: text('mine'), search: text('search') };
  }

  /** The `mine` and `search` of every leaderboard read the page sent that was narrowed by either. */
  const narrowedReads = () => getContestLeaderboardMock.mock.calls
    .map(([options]) => narrowingOf(options))
    .filter((query) => query.mine !== undefined || query.search !== undefined);

  it('asks the API for the entries a search finds and shows the rows it answers as sent, saying so when it answers none', async () => {
    const board = leaderboardWithTwoEntries();
    primeMocks({ leaderboard: board });
    primeNarrowedAnswers(board, ({ search }) => ({ eagle: ['entry-2'], 'shown anyway': ['entry-1'] })[search ?? ''] ?? []);

    renderLeaderboard();

    const search = await screen.findByRole('searchbox', { name: 'Find an entry' });
    fireEvent.change(search, { target: { value: 'eagle' } });

    await waitFor(() => expect(screen.queryByTestId('contest-leaderboard-entry-entry-1')).not.toBeInTheDocument());
    expect(screen.getByTestId('contest-leaderboard-entry-entry-2')).toBeInTheDocument();
    expect(narrowedReads()).toContainEqual({ mine: undefined, search: 'eagle' });

    // The page keeps what the API answers, though no name on the row holds the text.
    fireEvent.change(search, { target: { value: 'shown anyway' } });
    expect(await screen.findByTestId('contest-leaderboard-entry-entry-1')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'Nobody' } });

    expect(await screen.findByTestId('contest-leaderboard-no-match')).toBeInTheDocument();
  });

  it('shows every entry in the server\'s order, with no pages', async () => {
    primeMocks({ leaderboard: leaderboardWithEntries(30) });

    renderLeaderboard();

    expect(await screen.findByTestId('contest-leaderboard-entry-entry-1')).toBeInTheDocument();
    expect(screen.getAllByTestId(/^contest-leaderboard-entry-entry-\d+$/).map((row) => row.getAttribute('data-testid')))
      .toEqual(Array.from({ length: 30 }, (_, index) => `contest-leaderboard-entry-entry-${String(index + 1)}`));
    expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument();
  });

  /** Thirty entries, of which the viewer's team (squad-mine) holds those placed 3, 17 and 28. */
  function boardWithMyEntriesAt(places: number[]) {
    const board = leaderboardWithEntries(30);
    return {
      ...board,
      entries: board.entries.map((entry) => (places.includes(entry.position ?? 0)
        ? { ...entry, squad: { id: 'squad-mine', name: 'My Team' }, name: `My Team Entry ${String(entry.position)}` }
        : entry)),
    };
  }

  it('asks the API for the viewer\'s entries with My entries on and shows them as answered, each at its real place, and writes ?mine=1', async () => {
    const board = boardWithMyEntriesAt([3, 17, 28]);
    primeMocks({ leaderboard: board, mySquadId: 'squad-mine' });
    primeNarrowedAnswers(board, () => ['entry-3', 'entry-17', 'entry-28']);

    renderLeaderboard();
    // The switch needs the viewer's team, which the league context read brings after the contest.
    fireEvent.click(await screen.findByTestId('contest-leaderboard-my-entries'));

    expect(screen.getByTestId('contest-leaderboard-my-entries')).toBeChecked();
    await waitFor(() => expect(screen.getAllByTestId(/^contest-leaderboard-entry-entry-\d+$/)).toHaveLength(3));
    expect(screen.getAllByTestId(/^contest-leaderboard-entry-entry-\d+$/).map((row) => row.getAttribute('data-testid')))
      .toEqual(['contest-leaderboard-entry-entry-3', 'contest-leaderboard-entry-entry-17', 'contest-leaderboard-entry-entry-28']);
    expect(screen.getByTestId('contest-leaderboard-position-entry-28')).toHaveTextContent('28');
    expect(narrowedReads()).toContainEqual({ mine: 'true', search: undefined });
    expect(screen.getByTestId('address')).toHaveTextContent('?mine=1');
  });

  it('keeps My entries on across a reload, asking the API for the viewer\'s entries from ?mine=1 in the address', async () => {
    const board = boardWithMyEntriesAt([3, 17, 28]);
    primeMocks({ leaderboard: board, mySquadId: 'squad-mine' });
    primeNarrowedAnswers(board, () => ['entry-3', 'entry-17', 'entry-28']);

    renderLeaderboard('?mine=1');

    expect(await screen.findByTestId('contest-leaderboard-my-entries')).toBeChecked();
    expect(await screen.findByTestId('contest-leaderboard-entry-entry-28')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-leaderboard-entry-entry-1')).not.toBeInTheDocument();
    expect(narrowedReads()[0]).toEqual({ mine: 'true', search: undefined });
  });

  it('asks for both while My entries is on and a search is typed, and shows the whole board, theirs marked, once both are off', async () => {
    const board = boardWithMyEntriesAt([3, 17, 28]);
    primeMocks({ leaderboard: board, mySquadId: 'squad-mine' });
    primeNarrowedAnswers(board, ({ search }) => (search ? ['entry-17'] : ['entry-3', 'entry-17', 'entry-28']));

    renderLeaderboard('?mine=1');
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Find an entry' }), { target: { value: 'Entry 17' } });

    await waitFor(() => expect(screen.getAllByTestId(/^contest-leaderboard-entry-entry-\d+$/)).toHaveLength(1));
    expect(screen.getByTestId('contest-leaderboard-entry-entry-17')).toBeInTheDocument();
    expect(narrowedReads()).toContainEqual({ mine: 'true', search: 'Entry 17' });

    fireEvent.change(screen.getByRole('searchbox', { name: 'Find an entry' }), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('contest-leaderboard-my-entries'));

    await waitFor(() => expect(screen.getAllByTestId(/^contest-leaderboard-entry-entry-\d+$/)).toHaveLength(30));
    expect(screen.getByTestId('contest-leaderboard-entry-entry-1')).toBeInTheDocument();
    expect(screen.getByTestId('contest-leaderboard-entry-entry-3')).toHaveTextContent('Yours');
  });

  it('offers no My entries switch when the viewer has no entry on the leaderboard, and shows the whole board even with ?mine=1', async () => {
    primeMocks({ mySquadId: 'squad-elsewhere' });

    renderLeaderboard('?mine=1');

    await screen.findByTestId('contest-leaderboard-entry-entry-1');
    // The viewer's team comes from the league context; the answer is only meaningful once it has.
    await waitFor(() => expect(getLeagueMock).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('contest-leaderboard-my-entries')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-leaderboard-entry-entry-1')).toBeInTheDocument();
  });

  it('opens the entry a link names (?entry=), scrolled into view, and drops ?entry= by replace once it is closed', async () => {
    const scrolled: Element[] = [];
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function scrollIntoView(this: Element) {
      scrolled.push(this);
    });
    primeMocks({ leaderboard: leaderboardWithEntries(30) });

    renderLeaderboard('?entry=entry-28');

    const toggle = await screen.findByTestId('contest-leaderboard-entry-toggle-entry-28');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(scrolled).toEqual([screen.getByTestId('contest-leaderboard-entry-entry-28')]);

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('address')).toHaveTextContent(/^\|REPLACE$/);
    scroll.mockRestore();
  });

  it('ignores a linked entry the board doesn\'t show, another team\'s under My entries', async () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => undefined);
    const board = boardWithMyEntriesAt([3, 17, 28]);
    primeMocks({ leaderboard: board, mySquadId: 'squad-mine' });
    primeNarrowedAnswers(board, () => ['entry-3', 'entry-17', 'entry-28']);

    renderLeaderboard('?mine=1&entry=entry-2');

    expect(await screen.findByTestId('contest-leaderboard-my-entries')).toBeChecked();
    expect(await screen.findByTestId('contest-leaderboard-entry-toggle-entry-3')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('contest-leaderboard-entry-entry-2')).not.toBeInTheDocument();
    expect(scroll).not.toHaveBeenCalled();
    scroll.mockRestore();
  });

  it('ignores an entry id the contest doesn\'t hold, leaving every row closed', async () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => undefined);
    primeMocks({ leaderboard: leaderboardWithEntries(30) });

    renderLeaderboard('?entry=entry-unknown');

    expect(await screen.findByTestId('contest-leaderboard-entry-toggle-entry-1')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('contest-leaderboard-entry-toggle-entry-2')).toHaveAttribute('aria-expanded', 'false');
    expect(scroll).not.toHaveBeenCalled();
    scroll.mockRestore();
  });

  it('shows a server failure with no refusal code under the generic error, and logs it', async () => {
    getContestMock.mockReset();
    getContestLeaderboardMock.mockReset();
    getContestMock.mockResolvedValue(contestResponse('ACTIVE'));
    getContestLeaderboardMock.mockResolvedValue({ error: undefined, response: { status: 500 } });

    renderLeaderboard();

    expect(await screen.findByTestId('contest-leaderboard-error')).toBeInTheDocument();
    expect(screen.getByText('We couldn\'t load this leaderboard.')).toBeInTheDocument();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'contestLeaderboard.load.failed' }),
      'Contest leaderboard failed to load',
    );
  });

  it('puts the refusal code in the error\'s test id, so a refusal can be told apart from a failure', async () => {
    primeMocks({ leaderboardError: { code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN', kind: 'CONFLICT', message: 'Picks are hidden.' } });

    renderLeaderboard();

    expect(await screen.findByTestId('contest-leaderboard-error-CONTEST_LEADERBOARD_PICKS_HIDDEN')).toBeInTheDocument();
  });

  it('says the contest could not load when the contest read fails even though the leaderboard loaded', async () => {
    primeMocks();
    getContestMock.mockReset();
    getContestMock.mockResolvedValue({ error: { error: { code: 'CONTEST_NOT_FOUND', kind: 'NOT_FOUND', message: 'Contest not found' } }, response: { status: 404 } });

    renderLeaderboard();

    expect(await screen.findByText('We couldn\'t load this contest.')).toBeInTheDocument();
  });

});

describe('ContestLeaderboardPage — a contest of two events', () => {
  const MASTERS = { sportEventId: 'event-1', name: 'The Masters', weekName: null, startDate: '2026-04-09T12:00:00.000Z', endDate: null, ...sportPlay(Sport.GOLF), status: 'COMPLETED' as const, tierSetSeasonSlotId: null };
  const PGA = { sportEventId: 'event-2', name: 'PGA Championship', weekName: null, startDate: '2026-05-14T12:00:00.000Z', endDate: null, ...sportPlay(Sport.GOLF), status: 'IN_PROGRESS' as const, tierSetSeasonSlotId: null };

  function primeTwoEventMocks() {
    const leaderboard = { ...leaderboardResponse('-3').data, sportEventId: 'event-2', events: [boardEvent(MASTERS), boardEvent(PGA)] };
    primeMocks({ leaderboard });
    getContestLeaderboardMock.mockImplementation(({ query }: { query?: { sportEventId?: string } }) => Promise.resolve({ data: { ...leaderboard, sportEventId: query?.sportEventId ?? 'event-2' } }));
    const contest = contestResponse('ACTIVE');
    getContestMock.mockResolvedValue({
      data: { contest: { ...contest.data.contest, sportEvents: [MASTERS, PGA], ...coverageOfEvents({ sportEvents: [MASTERS, PGA] }, new Date('2026-04-01T00:00:00.000Z')) } },
    });
    return leaderboard;
  }




  it('opens an entry on the event the switcher shows, its place and total there over its picks', async () => {
    primeTwoEventMocks();

    renderLeaderboard();

    const switcher = await screen.findByTestId('contest-leaderboard-event-switcher');
    expect(switcher).toHaveValue('event-2');
    fireEvent.change(switcher, { target: { value: 'event-1' } });

    await waitFor(() => expect(getContestLeaderboardMock).toHaveBeenCalledWith(expect.objectContaining({
      query: { sportEventId: 'event-1' },
    })));
    const slotIds = coverageOfEvents({ sportEvents: [MASTERS, PGA] }, new Date('2026-04-01T00:00:00.000Z')).coveredSlots.map((slot) => slot.contestSeasonSlotId);
    getContestEntryStandingMock.mockResolvedValue(openedRow('entry-1', { contestSeasonSlotId: slotIds[0], slotResult: { displayPosition: 'T1', totalText: '-5' } }));
    fireEvent.click(await screen.findByTestId('contest-leaderboard-entry-toggle-entry-1'));

    expect(await screen.findByTestId('leaderboard-row-slot-entry-1')).toHaveTextContent('The Masters: T1 · -5');
    expectOneRowRead('entry-1', slotIds[0]);
  });

  it('shows a live page\'s next event as it is revealed or cancelled from the board\'s own poll, reading the contest once', async () => {
    const later = primeTwoEventMocks();
    const boardWith = (sportEventId: string, pga: ReturnType<typeof boardEvent>) => ({ data: { ...later, sportEventId, events: [boardEvent(MASTERS), pga] } });
    // The page loads the contest while the PGA is still to come: hidden, and as the contest read never says otherwise.
    const { data: { contest } } = contestResponse('ACTIVE');
    const loaded = { sportEvents: [MASTERS, { ...PGA, status: SportEventStatus.SCHEDULED }] };
    const coverage = coverageOfEvents(loaded, new Date('2026-04-01T00:00:00.000Z'));
    getContestMock.mockResolvedValue({ data: { contest: { ...contest, ...loaded, ...coverage, coveredSlots: coverage.coveredSlots.map((slot) => ({ ...slot, isRevealed: slot.sportEventId === MASTERS.sportEventId })) } } });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
    const nextPoll = async (board: ReturnType<typeof boardWith>) => {
      getContestLeaderboardMock.mockResolvedValue(board);
      await act(() => queryClient.refetchQueries({ predicate: ({ queryKey }) => JSON.stringify(queryKey).includes('getContestLeaderboard') }));
    };
    getContestLeaderboardMock.mockResolvedValue(boardWith('event-1', boardEvent({ ...PGA, status: SportEventStatus.SCHEDULED }, false)));

    renderLeaderboard('', queryClient);

    expect(await screen.findByTestId('contest-leaderboard-position-entry-1')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-leaderboard-event-switcher')).not.toBeInTheDocument();

    await nextPoll(boardWith('event-2', boardEvent({ ...PGA, status: SportEventStatus.COMPLETED })));
    const switcher = await screen.findByTestId('contest-leaderboard-event-switcher');
    expect(within(switcher).getAllByRole('option').map((option) => option.textContent)).toEqual([expect.stringContaining('The Masters'), expect.stringContaining('PGA Championship')]);
    expect(switcher).toHaveValue('event-2');
    expect(screen.queryByTestId('contest-schedule-notice')).not.toBeInTheDocument();

    await nextPoll(boardWith('event-2', boardEvent({ ...PGA, status: SportEventStatus.CANCELLED })));
    expect(await screen.findByTestId('contest-schedule-notice')).toHaveTextContent('PGA Championship');
    expect(getContestMock).toHaveBeenCalledTimes(1);
  });
});
