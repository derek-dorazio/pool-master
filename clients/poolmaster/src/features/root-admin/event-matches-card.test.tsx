import { SlotKind } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SportEventRoundMatchDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { EventRoundsTab } from './event-rounds-tab';
import { EventTabOutlet } from './test/event-tab-outlet';
import { sportEventFixture, sportLeagueFixture } from './sport-test-fixtures';
import { homeAwayMatchFixture, homeAwaySideResults, type HomeAwayMatchFixture } from '@/features/contests/test/match-fixtures';
import { roundSlot } from '@/features/contests/test/round-slots';

// The Event page's Matches grid and each match's dialog (#1890). Results come only from the feed
// (#2074), so the grid and dialog show them, and nothing enters or settles one again here: a correction
// is re-settled from the finding it raises (18.B).

const {
  getEventMock,
  getEventScheduleMock,
  getGameResultMock,
  listEventBracketTeamsMock,
  listSportLeaguesMock,
  mockLogger,
} = vi.hoisted(() => {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn(),
  };
  logger.child.mockReturnValue(logger);
  return {
    getEventMock: vi.fn(),
    getEventScheduleMock: vi.fn(),
    getGameResultMock: vi.fn(),
    listEventBracketTeamsMock: vi.fn(),
    listSportLeaguesMock: vi.fn(),
    mockLogger: logger,
  };
});

// The tab reads the rounds beside the matches; an empty schedule keeps that grid quiet.
const listEventRoundsMock = vi.fn(() => ({ data: { rounds: [] } }));

bindApiMocks({
  listEventRounds: listEventRoundsMock,
  getEvent: getEventMock,
  getEventSchedule: getEventScheduleMock,
  getGameResult: getGameResultMock,
  listEventBracketTeams: listEventBracketTeamsMock,
  listSportLeagues: listSportLeaguesMock,
});

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

const tournament = sportEventFixture({
  id: 'evt-1',
  sport: 'BASKETBALL',
  playsMatches: true,
  name: 'Harbour Classic',
  status: 'IN_PROGRESS',
  roundCount: 2,
});

const duke = { id: 'sep-1', name: 'Duke', seedNumber: 1 };
const vermont = { id: 'sep-2', name: 'Vermont', seedNumber: 16 };
const houston = { id: 'sep-3', name: 'Houston', seedNumber: null };
const texas = { id: 'sep-4', name: 'Texas', seedNumber: 15 };

function match(overrides: HomeAwayMatchFixture & Pick<SportEventRoundMatchDto, 'id' | 'matchNumber' | 'roundNumber'>): SportEventRoundMatchDto {
  return homeAwayMatchFixture({
    sportEventId: 'evt-1',
    slot: overrides.roundNumber === 2 ? roundSlot(SlotKind.FINAL, 'Final') : roundSlot(SlotKind.SEMIFINAL, 'Semifinals'),
    isNeutralSite: true,
    ...overrides,
  });
}

const MATCHES = [
  match({
    id: 'm-1', matchNumber: 1, roundNumber: 1, home: 'sep-1', away: 'sep-2',
    status: 'COMPLETED', winnerSide: 'HOME', homeScore: 80, awayScore: 61, completedAt: '2026-03-20T22:00:00.000Z',
  }),
  match({
    id: 'm-2', matchNumber: 2, roundNumber: 1, home: 'sep-3', away: 'sep-4', isNeutralSite: false,
    status: 'COMPLETED', winnerSide: 'AWAY', homeScore: 1, awayScore: 1, homeShootoutScore: 3, awayShootoutScore: 4,
  }),
  match({ id: 'm-3', matchNumber: 1, roundNumber: 2, home: 'sep-1' }),
  match({
    id: 'm-4', matchNumber: 2, roundNumber: 2, home: 'sep-2', away: 'sep-4',
    status: 'COMPLETED', homeScore: 70, awayScore: 70,
  }),
];

/** Each game's result, as the read by its id answers it. */
const RESULTS: Record<string, HomeAwayMatchFixture> = {
  'm-1-g1': { homeScore: 80, awayScore: 61, isNeutralSite: true, periodScores: [{ periodNumber: 1, homeScore: 38, awayScore: 30 }, { periodNumber: 2, homeScore: 80, awayScore: 61 }] },
  'm-2-g1': { homeScore: 1, awayScore: 1, homeShootoutScore: 3, awayShootoutScore: 4 },
};

function seed(matches: SportEventRoundMatchDto[] = MATCHES) {
  getEventMock.mockResolvedValue({ data: { event: tournament } });
  listSportLeaguesMock.mockResolvedValue({
    data: { sportLeagues: [sportLeagueFixture({ id: tournament.sportLeagueId, name: 'NCAA Men\'s Basketball' })] },
  });
  listEventBracketTeamsMock.mockResolvedValue({ data: { teams: [duke, vermont, houston, texas] } });
  getEventScheduleMock.mockResolvedValue({ data: { matches } });
  getGameResultMock.mockImplementation(({ path: { gameId } }: { path: { gameId: string } }) => Promise.resolve({ data: { result: { gameId, sideResults: homeAwaySideResults(RESULTS[gameId] ?? {}) } } }));
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/manage/sports/basketball/events/evt-1/rounds']}>
        <Routes>
          <Route element={<EventTabOutlet />} path="/manage/sports/:sport/events/:eventId">
            <Route element={<EventRoundsTab />} path="rounds" />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openMatch(roundNumber: number, matchNumber: number) {
  const row = await screen.findByTestId(`root-admin-event-match-${String(roundNumber)}-${String(matchNumber)}`);
  await userEvent.click(within(row).getByTestId('data-grid-row-opens-dialog'));
  return screen.findByTestId('root-admin-event-match-dialog');
}

describe('The Event page\'s Matches grid', () => {
  afterEach(() => {
    vi.clearAllMocks();
    mockLogger.child.mockReturnValue(mockLogger);
  });

  it('names each match by its seeded sides, "vs" on a neutral site and away @ home otherwise, TBD for a side not decided yet', async () => {
    seed();
    renderPage();

    expect(await screen.findByTestId('root-admin-event-match-1-1')).toHaveTextContent('(1) Duke vs (16) Vermont');
    expect(screen.getByTestId('root-admin-event-match-1-2')).toHaveTextContent('(15) Texas @ Houston');
    expect(screen.getByTestId('root-admin-event-match-2-1')).toHaveTextContent('(1) Duke vs TBD');
  });

  it('shows who won each match, a tie, and nothing for one not decided, and reads no score', async () => {
    seed();
    renderPage();

    expect(await screen.findByTestId('root-admin-event-match-1-2')).toHaveTextContent('(15) Texas @ Houston');
    const winnerOf = (row: string) => within(screen.getByTestId(`root-admin-event-match-${row}`)).getAllByRole('cell').map((cell) => cell.textContent);
    expect(winnerOf('1-1')).toContain('(1) Duke');
    expect(winnerOf('1-2')).toContain('(15) Texas');
    expect(winnerOf('2-2')).toContain('Tie');
    expect(winnerOf('2-1')).not.toContain('Tie');
    expect(getGameResultMock).not.toHaveBeenCalled();
  });

  it('says the matches could not load when the bracket read fails', async () => {
    seed();
    getEventScheduleMock.mockResolvedValue({ error: { error: { code: 'INTERNAL', kind: 'INVALID_REQUEST', message: 'Down for a moment.' } }, status: 500 });
    renderPage();

    expect(await screen.findByTestId('root-admin-event-matches-state-error')).toBeInTheDocument();
  });

  it('opens a final match\'s details with its winner and when it was settled, and offers no Settle again: a correction is re-settled from its finding', async () => {
    seed();
    renderPage();

    const dialog = await openMatch(1, 1);
    expect(within(dialog).getByTestId('root-admin-event-match-dialog-winner')).toHaveTextContent('(1) Duke');
    expect(within(dialog).getByTestId('root-admin-event-match-dialog-last-result')).not.toHaveTextContent('Not yet');
    expect(within(dialog).queryByRole('button', { name: /settle/i })).not.toBeInTheDocument();
  });

  it('shows each side with how it came out, and each game with each side\'s score, shoot-out and where it played, with no Edit', async () => {
    seed();
    renderPage();

    const neutral = await openMatch(1, 1);
    expect(within(neutral).getByTestId('root-admin-event-match-dialog-side-1')).toHaveTextContent('(16) VermontLost');
    expect(within(neutral).getByTestId('root-admin-event-match-dialog-side-2')).toHaveTextContent('(1) DukeWon');
    await waitFor(() => expect(within(neutral).getByTestId('root-admin-event-match-dialog-game-1')).toHaveTextContent('Final · (16) Vermont 61 · (1) Duke 80'));
    expect(within(neutral).getByTestId('root-admin-event-match-dialog-game-1')).toHaveTextContent('(16) Vermont: Neutral site, Period 1 30, Period 2 61 · (1) Duke: Neutral site, Period 1 38, Period 2 80');
    expect(getGameResultMock).toHaveBeenCalledTimes(1);
    expect(getGameResultMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'evt-1', gameId: 'm-1-g1' } }));
    expect(within(neutral).queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');

    const away = await openMatch(1, 2);
    await waitFor(() => expect(within(away).getByTestId('root-admin-event-match-dialog-game-1')).toHaveTextContent('(15) Texas 1 (4 shoot-out) · Houston 1 (3 shoot-out)'));
    expect(within(away).getByTestId('root-admin-event-match-dialog-game-1')).toHaveTextContent('(15) Texas: Away · Houston: Home');
  });

  it('names the away side the winner when the away side won', async () => {
    seed();
    renderPage();

    const dialog = await openMatch(1, 2);
    expect(within(dialog).getByTestId('root-admin-event-match-dialog-winner')).toHaveTextContent('(15) Texas');
  });

  it('calls a final match with no winner a tie', async () => {
    seed();
    renderPage();

    const dialog = await openMatch(2, 2);
    expect(within(dialog).getByTestId('root-admin-event-match-dialog-winner')).toHaveTextContent('Tie');
  });

  it('shows an unplayed match as not announced, not decided and not settled', async () => {
    seed();
    renderPage();

    const dialog = await openMatch(2, 1);
    expect(within(dialog).getByTestId('root-admin-event-match-dialog-starts')).toHaveTextContent('Not announced');
    expect(await within(dialog).findByText(/TBD no score · \(1\) Duke no score/)).toBeInTheDocument();
    expect(within(dialog).getByTestId('root-admin-event-match-dialog-winner')).toHaveTextContent('Not decided');
    expect(within(dialog).getByTestId('root-admin-event-match-dialog-last-result')).toHaveTextContent('Not yet');
  });

  it('reads one game\'s score per click in a series, and none until then', async () => {
    const [series] = MATCHES;
    const [first] = series.games;
    seed([{ ...series, games: [first, { ...first, id: 'm-1-g2', gameNumber: 2 }] }]);
    renderPage();

    const dialog = await openMatch(1, 1);
    expect(within(dialog).getByTestId('root-admin-event-match-dialog-game-2')).toHaveTextContent('Final Show score');
    expect(getGameResultMock).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByTestId('root-admin-event-match-dialog-game-1-score-show'));
    await waitFor(() => expect(within(dialog).getByTestId('root-admin-event-match-dialog-game-1')).toHaveTextContent('(1) Duke 80'));
    expect(getGameResultMock).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByTestId('root-admin-event-match-dialog-game-2')).toHaveTextContent('Final Show score');
  });

  it('says a score could not load, keeps the rest of the match, and reads it again on Try again', async () => {
    seed();
    getGameResultMock.mockResolvedValueOnce({ error: { error: { code: 'INTERNAL', kind: 'INVALID_REQUEST', message: 'Down for a moment.' } }, status: 500 });
    renderPage();

    const dialog = await openMatch(1, 1);
    const failed = await within(dialog).findByTestId('root-admin-event-match-dialog-game-1-score-error');
    expect(within(dialog).getByTestId('root-admin-event-match-dialog-game-1')).toHaveTextContent(/^Game 1\s*Final|^Final/);
    expect(within(dialog).getByTestId('root-admin-event-match-dialog-winner')).toHaveTextContent('(1) Duke');
    await userEvent.click(within(failed).getByRole('button'));
    await waitFor(() => expect(within(dialog).getByTestId('root-admin-event-match-dialog-game-1')).toHaveTextContent('(1) Duke 80'));
  });
});
