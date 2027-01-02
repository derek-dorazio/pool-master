import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LeaderboardKind } from '@poolmaster/contract';
import type { ContestDetailDto, ContestEntryStandingSummaryDto, ContestLeaderboardResponse, SurvivorLeaderboardResponse } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { bindApiMocks } from '@/test/msw-api';
import { bracketContestFixture, bracketLeaderboardFixture, bracketLeagueContextFixture } from '../test/bracket-fixtures';
import { pickEmPicks, rosterPicks, standingWith, survivorPicks } from '../test/entry-standing-fixtures';
import { answeredRead, bothAnswered, finalBoard, rosterContestFixture, rosterLeaderboardFixture, rosterRowFixture } from '../test/leaderboard-fixtures';
import {
  pickEmBoardContestFixture,
  pickEmLeaderboardFixture,
  playoffSurvivorContestFixture,
  playoffSurvivorLeaderboardFixture,
  survivorLeaderboardFixture,
} from '../test/pick-em-fixtures';
import { eventRoundsResponse, TOURNAMENT_ROUND_SLOTS } from '../test/round-slots';
import { Leaderboard, type LeaderboardRead } from './index';

const { getContestEntryStandingMock, getLeagueMock, listEventRoundsMock } = vi.hoisted(() => ({
  getContestEntryStandingMock: vi.fn(),
  getLeagueMock: vi.fn(),
  listEventRoundsMock: vi.fn(),
}));

bindApiMocks({ getContestEntryStanding: getContestEntryStandingMock, getLeague: getLeagueMock, listEventRounds: listEventRoundsMock });

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, isRootAdmin: false, user: { id: 'user-1', isRootAdmin: false }, clearSession: vi.fn() }),
}));

beforeEach(() => {
  // The viewer's team is squad-1.
  getLeagueMock.mockReset().mockResolvedValue({ data: bracketLeagueContextFixture() });
  getContestEntryStandingMock.mockReset();
  listEventRoundsMock.mockReset().mockResolvedValue(eventRoundsResponse('event-1', TOURNAMENT_ROUND_SLOTS));
});

function Address() {
  const { pathname } = useLocation();
  return <div data-testid="address">{`${pathname}|${useNavigationType()}`}</div>;
}

function renderBoard(contest: ContestDetailDto, read: LeaderboardRead, search = '') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[{ pathname: '/league/BIGDAWGS/contests/contest-1', search }]}>
        <Address />
        <Routes>
          <Route element={<Leaderboard contest={contest} read={read} />} path="/league/:leagueCode/contests/:contestId" />
          <Route element={null} path="*" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const shownEntryIds = () => screen.getAllByTestId(/^contest-leaderboard-entry-entry-/).map((row) => row.getAttribute('data-entry-id'));
const noteOf = (entryId: string) => screen.getByTestId(`contest-leaderboard-note-${entryId}`);
const openRow = (entryId: string) => fireEvent.click(screen.getByTestId(`contest-leaderboard-entry-toggle-${entryId}`));

/** Opened rows answer with `picks`, in the slot asked for. */
function openedRowsShow(picks: Parameters<typeof standingWith>[0], overrides: Parameters<typeof standingWith>[1] = {}) {
  getContestEntryStandingMock.mockImplementation(({ path, query }: { path: { entryId: string }; query: { contestSeasonSlotId: string } }) =>
    Promise.resolve({ data: standingWith(picks, { id: path.entryId, contestSeasonSlotId: query.contestSeasonSlotId, slotResult: null, ...overrides }) }));
}

describe('Leaderboard of a contest that picks a lineup', () => {
  const contest = rosterContestFixture();
  // Not in place order, so a board that sorted them would show it.
  const board = rosterLeaderboardFixture({ entries: [rosterRowFixture(2, 'Chalk Talk'), rosterRowFixture(1, 'Birdie Hunters')] });
  const readOf = (overrides: Partial<ContestLeaderboardResponse> = {}, searching = {}): LeaderboardRead => ({
    kind: LeaderboardKind.ROSTER, ...bothAnswered({ ...board, ...overrides }), search: '', onSearch: vi.fn(), onShowEvent: vi.fn(), ...searching,
  });

  it('lists each entry as its place, name and total in the order sent, under Standings, every row closed and none of its picks read', async () => {
    renderBoard(contest, readOf());

    expect(within(screen.getByRole('region', { name: 'Standings' })).getByTestId('contest-leaderboard-entries')).toBeInTheDocument();
    expect(shownEntryIds()).toEqual(['entry-2', 'entry-1']);
    expect(screen.getByTestId('contest-leaderboard-position-entry-2')).toHaveTextContent('2');
    expect(screen.getByTestId('contest-leaderboard-total-entry-2')).toHaveTextContent('-8');
    expect(screen.queryByTestId('contest-leaderboard-note-entry-2')).not.toBeInTheDocument();
    expect(await within(screen.getByTestId('contest-leaderboard-entry-entry-1')).findByText('Yours')).toBeInTheDocument();
    expect(within(screen.getByTestId('contest-leaderboard-entry-entry-2')).queryByText('Yours')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-leaderboard-entry-toggle-entry-1')).toHaveAttribute('aria-expanded', 'false');
    expect(getContestEntryStandingMock).not.toHaveBeenCalled();
  });

  it('names each entry alone on its bar with an (i) for its team, and opening the (i) leaves the row closed', () => {
    renderBoard(contest, readOf());
    const bar = screen.getByTestId('contest-leaderboard-entry-entry-2');

    expect(bar).not.toHaveTextContent('Team 2');
    fireEvent.click(within(bar).getByRole('button', { name: 'About Chalk Talk' }));

    expect(screen.getByTestId('contest-leaderboard-entry-peek-entry-2-callout')).toBeInTheDocument();
    expect(screen.getByTestId('contest-leaderboard-entry-toggle-entry-2')).toHaveAttribute('aria-expanded', 'false');
  });

  it('opens an entry on its lineup in the event shown, with a link to its own page, until it is closed', async () => {
    openedRowsShow(rosterPicks());
    renderBoard(contest, readOf());

    openRow('entry-2');

    expect(await screen.findByTestId('contest-leaderboard-pick-entry-2-pick-1')).toHaveTextContent('Scottie Scheffler');
    expect(screen.getByTestId('contest-leaderboard-entry-page-entry-2')).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-1/entries/entry-2');
    expect(getContestEntryStandingMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: { contestId: 'contest-1', entryId: 'entry-2' },
      query: { contestSeasonSlotId: contest.coveredSlots[0]?.contestSeasonSlotId },
    }));

    openRow('entry-2');
    expect(screen.queryByTestId('contest-leaderboard-pick-entry-2-pick-1')).not.toBeInTheDocument();
  });

  it('asks for another event from its switcher, which offers only the events whose picks are revealed', () => {
    const onShowEvent = vi.fn();
    const [first] = board.events;
    const events = [first, { ...first, sportEventId: 'event-2', name: 'PGA Championship' }, { ...first, sportEventId: 'event-3', name: 'The Open', isRevealed: false }];
    renderBoard(contest, readOf({ events }, { onShowEvent }));
    const switcher = screen.getByTestId('contest-leaderboard-event-switcher');
    expect(within(switcher).getAllByRole('option').map((option) => option.getAttribute('value'))).toEqual(['event-1', 'event-2']);

    fireEvent.change(switcher, { target: { value: 'event-2' } });

    expect(onShowEvent).toHaveBeenCalledExactlyOnceWith('event-2');
  });

  it.each([
    ['states how many picks count, of the full entry the API names', { count: 4, pickCount: 6 }, 'Best 4 of 6 golfers count'],
    ['states no rule when the full entry\'s size is not known yet, rather than guess at it', { count: 4, pickCount: null }, null],
    ['states no rule when every pick counts', { count: 2, pickCount: 2 }, null],
  ])('%s', (_, rule, words) => {
    renderBoard(contest, readOf({ countingRule: { type: 'BEST_N', ...rule } }));

    expect(screen.queryByTestId('contest-leaderboard-header-meta')?.textContent ?? null).toBe(words);
  });

  it('counts players in a contest that picks players, though the sport\'s competitors are teams', () => {
    renderBoard({ ...contest, sport: 'FOOTBALL', picksPlayers: true }, readOf());

    expect(screen.getByTestId('contest-leaderboard-header-meta')).toHaveTextContent('Best 4 of 6 players count');
  });

  it('keeps loading, never saying "Round 2", until the names of the round it is on have loaded', async () => {
    let answer: (value: unknown) => void = () => undefined;
    listEventRoundsMock.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    renderBoard(contest, readOf({ currentRound: { roundNumber: 2, isComplete: true } }));

    await waitFor(() => expect(listEventRoundsMock).toHaveBeenCalled());
    expect(screen.getByText('Loading contest leaderboard...')).toBeInTheDocument();
    answer(eventRoundsResponse('event-1', TOURNAMENT_ROUND_SLOTS));

    expect(await screen.findByTestId('contest-leaderboard-round-cue')).toHaveTextContent('Round of 32');
  });

  it('names the round by its number when its name cannot be read, rather than loading for ever', async () => {
    listEventRoundsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'rounds unavailable' } } });
    renderBoard(contest, readOf({ currentRound: { roundNumber: 2, isComplete: false } }));

    expect(await screen.findByTestId('contest-leaderboard-round-cue')).toHaveTextContent('Round 2 — In Progress');
  });

  it('shows no round, and reads no round names, for a board that says none', () => {
    renderBoard(contest, readOf());

    expect(screen.queryByTestId('contest-leaderboard-round-cue')).not.toBeInTheDocument();
    expect(listEventRoundsMock).not.toHaveBeenCalled();
  });

  it('says nobody entered in one line, with nothing to search', () => {
    renderBoard(contest, readOf({ entries: [] }));

    expect(screen.getByText('No entries.')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-leaderboard-search')).not.toBeInTheDocument();
  });

  it('opens a final board on its winners, and says each pick\'s score can differ from the frozen standings, never a "team" score', async () => {
    renderBoard({ ...contest, status: 'COMPLETED' }, readOf(finalBoard(board)));

    expect(screen.getByTestId('contest-winners-winner-names')).toHaveTextContent('Birdie Hunters');
    fireEvent.click(screen.getByTestId('contest-leaderboard-settled-note'));
    const note = await screen.findByTestId('contest-leaderboard-settled-note-card');
    expect(note).toHaveTextContent("Entry standings are frozen at settlement; each pick's score shows current event data and can differ after a late score correction.");
    expect(note).not.toHaveTextContent(/team/i);
  });
});

describe('Leaderboard of a pick\'em contest', () => {
  const contest = pickEmBoardContestFixture({ status: 'ACTIVE' });
  const readOf = (board = pickEmLeaderboardFixture(), kept: readonly string[] | null = null, searching = {}): LeaderboardRead => ({
    kind: LeaderboardKind.PICK_EM, ...bothAnswered(board, kept), search: '', onSearch: vi.fn(), ...searching,
  });

  it('lists each entry with its season total, picks right and picks winning now, under the contest\'s rules', () => {
    renderBoard(contest, readOf());

    expect(shownEntryIds()).toEqual(['entry-2', 'entry-1']);
    expect(screen.getByTestId('contest-leaderboard-total-entry-2')).toHaveTextContent('3');
    expect(noteOf('entry-2')).toHaveTextContent('3 right · 1 winning now');
    expect(noteOf('entry-1')).toHaveTextContent('1 right · 0 winning now');
    expect(screen.getByTestId('contest-leaderboard-header-meta')).toHaveTextContent('Straight up');
    expect(screen.getByTestId('contest-leaderboard-entries-row-count')).toHaveTextContent(/^2 entries$/);
  });

  it('says only the picks right, and nothing about winning now, while no game is being played', () => {
    const board = pickEmLeaderboardFixture();
    renderBoard(contest, readOf({ ...board, entries: board.entries.map((entry) => ({ ...entry, standing: { kind: 'PICK_EM', correctPickCount: 3, winningInPlayPickCount: null } })) }));

    expect(noteOf('entry-2')).toHaveTextContent(/^3 right$/);
  });

  it('opens an entry on its picks in the week under way, its place and total there over them', async () => {
    openedRowsShow(pickEmPicks(), { slotResult: { displayPosition: 'T1', totalText: '1' } });
    renderBoard(contest, readOf());

    openRow('entry-2');

    expect(await screen.findByTestId('entry-standing-game-week2-game-1-pick-entry-2')).toHaveTextContent('KC');
    expect(screen.getByTestId('leaderboard-row-slot-entry-2')).toHaveTextContent('Week 2: T1 · 1');
  });

  it('opens an entry on the earlier week the viewer turns to, offering only the weeks that have started', async () => {
    openedRowsShow(pickEmPicks(), { slotResult: { displayPosition: 'T1', totalText: '1' } });
    const board = pickEmLeaderboardFixture();
    renderBoard(contest, readOf({ ...board, weeks: [...board.weeks, { contestSeasonSlotId: 'slot-week-3', name: 'Week 3', status: 'SCHEDULED', started: false }] }));
    const switcher = screen.getByTestId('pick-em-leaderboard-week-switcher');
    expect(switcher).toHaveValue('slot-week-2');
    expect(within(switcher).getAllByRole('option').map((option) => option.getAttribute('value'))).toEqual(['slot-week-1', 'slot-week-2']);

    fireEvent.change(switcher, { target: { value: 'slot-week-1' } });
    openRow('entry-2');

    expect(await screen.findByTestId('leaderboard-row-slot-entry-2')).toHaveTextContent('Week 1: T1 · 1');
    expect(getContestEntryStandingMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ query: { contestSeasonSlotId: 'slot-week-1' } }));
  });

  it('names a week called off in the cancelled notice, from the board\'s own list of weeks', () => {
    const board = pickEmLeaderboardFixture();
    renderBoard(contest, readOf({ ...board, weeks: [{ ...board.weeks[0], status: 'CANCELLED' }, board.weeks[1]] }));

    expect(screen.getByTestId('contest-schedule-notice')).toHaveTextContent('Week 1');
  });

  it('lists entries unranked before the first kickoff, says points show from then, and offers no week to turn to', () => {
    const before = pickEmLeaderboardFixture();
    renderBoard(contest, readOf({
      ...before,
      weeks: before.weeks.map((week) => ({ ...week, status: 'SCHEDULED', started: false })),
      entries: before.entries.map((entry) => ({ ...entry, position: null, displayPosition: null, totalText: null })),
    }));

    expect(screen.getByTestId('pick-em-leaderboard-not-started')).toHaveTextContent('Points show from the first kickoff.');
    expect(screen.getByTestId('contest-leaderboard-position-entry-2')).toHaveTextContent('—');
    expect(screen.getByTestId('contest-leaderboard-total-entry-2')).toHaveTextContent('—');
    expect(screen.queryByTestId('pick-em-leaderboard-week-switcher')).not.toBeInTheDocument();
  });

  it('heads a final board with its winner and their season total', () => {
    renderBoard({ ...contest, status: 'COMPLETED' }, readOf(finalBoard(pickEmLeaderboardFixture())));

    expect(screen.getByTestId('contest-winners-winner')).toHaveTextContent('WinnerChalk All The Way3');
  });

  it('hands a typed search to the page and shows the rows its read kept, counted against the whole board', () => {
    const onSearch = vi.fn();
    renderBoard(contest, readOf(pickEmLeaderboardFixture(), ['entry-1'], { onSearch, search: 'Mor' }));

    expect(screen.getByTestId('contest-leaderboard-search')).toHaveValue('Mor');
    expect(shownEntryIds()).toEqual(['entry-1']);
    expect(screen.getByTestId('contest-leaderboard-entries-row-count')).toHaveTextContent('1 of 2 entries');
    fireEvent.change(screen.getByTestId('contest-leaderboard-search'), { target: { value: 'Morgan' } });

    expect(onSearch).toHaveBeenCalledExactlyOnceWith('Morgan');
  });

  it('says so when its read kept no row', () => {
    renderBoard(contest, readOf(pickEmLeaderboardFixture(), []));

    expect(screen.getByTestId('contest-leaderboard-no-match')).toBeInTheDocument();
  });
});

describe('Leaderboard of a survivor contest', () => {
  const contest = pickEmBoardContestFixture({ status: 'ACTIVE', contestType: 'SURVIVOR' });
  const readOf = (board: SurvivorLeaderboardResponse = survivorLeaderboardFixture()): LeaderboardRead => ({
    kind: LeaderboardKind.SURVIVOR, ...bothAnswered(board), search: '', onSearch: vi.fn(),
  });

  it('lists each entry with whether it is in, the week that put it out, its weeks survived and its pick once that shows', () => {
    renderBoard(contest, readOf());

    expect(shownEntryIds()).toEqual(['entry-1', 'entry-2']);
    expect(screen.getByTestId('survivor-leaderboard-standing-entry-1')).toHaveTextContent(/^In$/);
    expect(screen.getByTestId('survivor-leaderboard-standing-entry-2')).toHaveTextContent('Out · Week 2');
    expect(screen.getByTestId('survivor-leaderboard-pick-entry-2')).toHaveTextContent('Picked CHI');
    // The API sends no pick before its game kicks off, the viewer's own included.
    expect(screen.queryByTestId('survivor-leaderboard-pick-entry-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-leaderboard-entry-entry-1')).toHaveTextContent('1Weeks');
    expect(screen.getByTestId('survivor-leaderboard-still-in')).toHaveTextContent('1 entry still in.');
  });

  it('opens an entry on its pick in the week under way, and in the earlier week the viewer turns to', async () => {
    openedRowsShow(survivorPicks());
    renderBoard(contest, readOf());

    openRow('entry-2');

    expect(await screen.findByTestId('entry-standing-survivor')).toHaveTextContent('KC at BUF✗ Lost 20–⁠24 · Life lost');
    expect(getContestEntryStandingMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ query: { contestSeasonSlotId: 'slot-week-2' } }));

    fireEvent.change(screen.getByTestId('survivor-leaderboard-week-switcher'), { target: { value: 'slot-week-1' } });

    await waitFor(() => expect(getContestEntryStandingMock).toHaveBeenLastCalledWith(expect.objectContaining({ query: { contestSeasonSlotId: 'slot-week-1' } })));
  });

  it('heads a final board with its winner and the weeks they survived', () => {
    renderBoard({ ...contest, status: 'COMPLETED' }, readOf(finalBoard(survivorLeaderboardFixture())));

    expect(screen.getByTestId('contest-winners')).toHaveTextContent('Morgan’s PicksWeeks survived: 1');
  });

  it('says picks show from kickoff before the first week starts, offering no week to turn to', () => {
    const before = survivorLeaderboardFixture();
    renderBoard(contest, readOf({ ...before, weeks: before.weeks.map((week) => ({ ...week, status: 'SCHEDULED', started: false })) }));

    expect(screen.getByTestId('survivor-leaderboard-not-started')).toHaveTextContent('Picks show from each game\'s kickoff.');
    expect(screen.queryByTestId('survivor-leaderboard-week-switcher')).not.toBeInTheDocument();
  });

  it('says no entry has submitted a week yet, counting none still in, for a board with none', () => {
    renderBoard(contest, readOf(survivorLeaderboardFixture({ entries: [] })));

    expect(screen.getByTestId('contest-leaderboard-entries')).toHaveTextContent('No entry has submitted a week yet.');
    expect(screen.queryByTestId('survivor-leaderboard-still-in')).not.toBeInTheDocument();
  });

  it('names the playoff round an entry went out in by the contest\'s covered slot, with no read of the event\'s rounds', () => {
    renderBoard(playoffSurvivorContestFixture(), readOf(playoffSurvivorLeaderboardFixture()));

    expect(screen.getByTestId('survivor-leaderboard-standing-entry-2')).toHaveTextContent('Out · Conference Championship');
    expect(listEventRoundsMock).not.toHaveBeenCalled();
  });

  it.each([
    ['a two-life contest\'s rules as a loss costing a life and a second putting the entry out', { lives: 2, reuseTeamsOnceAllUsed: false }, 'Pick one team to win each week, and never the same team twice. A loss, a tie or a week not submitted before entries close costs a life. You can lose once and stay in; a second loss puts you out.'],
    ['a one-life contest\'s rules as a loss putting the entry out, with teams picked again once every team is used', { lives: 1, reuseTeamsOnceAllUsed: true }, 'Pick one team to win each week, and never the same team twice until every team has been picked. A loss, a tie or a week not submitted before entries close puts the entry out. The contest ends after its last week, or sooner if one entry or none is left. The last entries standing win.'],
  ])('reads %s, from the rules the API sends with the board', (_, rules, words) => {
    renderBoard(contest, readOf(survivorLeaderboardFixture({ rules: { contestType: 'SURVIVOR', ...rules } })));

    expect(screen.getByTestId('contest-leaderboard-header-meta')).toHaveTextContent(words);
  });
});

describe('Leaderboard of a bracket contest', () => {
  const contest = bracketContestFixture({ status: 'ACTIVE' });
  const readOf = (board = bracketLeaderboardFixture(), kept: readonly string[] | null = null): LeaderboardRead => ({ kind: LeaderboardKind.BRACKET, ...bothAnswered(board, kept) });
  const cell = (column: string, entryId: string) => screen.getByTestId(`bracket-leaderboard-table-${column}-${entryId}`);

  it('ranks each entry in columns with its place, champion, points and most possible, the viewer\'s own marked and their best named', async () => {
    renderBoard(contest, readOf());

    expect(screen.getAllByRole('columnheader').map((header) => header.textContent.replace(/[^A-Za-z]/g, ''))).toEqual(['Place', 'Entry', 'Champion', 'Pts', 'Max', 'Actions']);
    const leader = screen.getByTestId('bracket-leaderboard-row-entry-2');
    expect(cell('place', 'entry-2')).toHaveTextContent('1');
    expect(cell('entry', 'entry-2')).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-1/entries/entry-2');
    expect(leader).not.toHaveTextContent('Derek’s Great Golf Guys');
    expect(within(leader).getByRole('button', { name: 'About Chalk All The Way' })).toBeInTheDocument();
    expect(cell('champion', 'entry-2')).toHaveTextContent('1Duke');
    expect(cell('total', 'entry-2')).toHaveTextContent('12');
    expect(within(leader).getByRole('cell', { name: '20' })).toBeInTheDocument();

    expect(await within(screen.getByTestId('bracket-leaderboard-row-entry-1')).findByText('Yours')).toBeInTheDocument();
    expect(within(leader).queryByText('Yours')).not.toBeInTheDocument();
    expect(screen.getByTestId('bracket-leaderboard-my-best')).toHaveTextContent('Your best: 2 · Derek’s Bracket, 8');
  });

  it('marks each champion by how it stands: still to come, right once it has won, wrong once out, and a dash for none picked', () => {
    const board = bracketLeaderboardFixture();
    const [first, second] = board.entries;
    const withChampion = (id: string, outcome: 'PENDING' | 'CORRECT' | 'BUSTED' | null): ContestEntryStandingSummaryDto => {
      if (first.standing.kind !== 'BRACKET' || !first.standing.champion) throw new Error('the fixture names no champion');
      return { ...first, id, standing: { ...first.standing, champion: outcome && { ...first.standing.champion, outcome } } };
    };
    renderBoard(contest, readOf({ ...board, entries: [withChampion('ahead', 'PENDING'), withChampion('won', 'CORRECT'), withChampion('out', 'BUSTED'), withChampion('none', null), second] }));

    expect(['ahead', 'won', 'out'].map((id) => cell('champion', id).getAttribute('data-mark'))).toEqual(['none', 'right', 'wrong']);
    expect(cell('champion', 'none')).toHaveTextContent('—');
  });

  it('finds an entry by its team\'s name in the board\'s search', async () => {
    renderBoard(contest, readOf());

    fireEvent.change(screen.getByTestId('contest-leaderboard-search'), { target: { value: 'golf guys' } });

    await waitFor(() => expect(screen.queryByTestId('bracket-leaderboard-row-entry-1')).not.toBeInTheDocument());
    expect(screen.getByTestId('bracket-leaderboard-row-entry-2')).toBeInTheDocument();
  });

  it('opens an entry\'s bracket on its own page from View bracket in its row\'s actions', async () => {
    renderBoard(contest, readOf());
    await screen.findByText('Yours');

    await userEvent.click(screen.getByTestId('bracket-leaderboard-actions-entry-2'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'View bracket' }));

    expect(screen.getByTestId('address')).toHaveTextContent('/league/BIGDAWGS/contests/contest-1/entries/entry-2|PUSH');
  });

  it('goes on to the page of the entry a link names (?entry=), by replace, so Back leaves the contest', () => {
    renderBoard(contest, readOf(), '?entry=entry-2');

    expect(screen.getByTestId('address')).toHaveTextContent('/league/BIGDAWGS/contests/contest-1/entries/entry-2|REPLACE');
  });

  it('stays on the board for a linked entry its rows leave out', () => {
    renderBoard(contest, readOf(bracketLeaderboardFixture(), ['entry-1']), '?mine=1&entry=entry-2');

    expect(screen.getByTestId('bracket-leaderboard-row-entry-1')).toBeInTheDocument();
    expect(screen.getByTestId('address')).toHaveTextContent('/league/BIGDAWGS/contests/contest-1|POP');
  });

  it('leads the board with an unplaced entry\'s place and total as dashes, and names no best for a viewer with none placed', async () => {
    const board = bracketLeaderboardFixture();
    renderBoard(contest, readOf({ ...board, entries: board.entries.map((entry) => ({ ...entry, position: null, displayPosition: null, totalText: null })) }));

    expect(await screen.findByText('Yours')).toBeInTheDocument();
    expect(cell('place', 'entry-1')).toHaveTextContent('—');
    expect(cell('total', 'entry-1')).toHaveTextContent('—');
    expect(screen.queryByTestId('bracket-leaderboard-my-best')).not.toBeInTheDocument();
  });

  it('marks nothing Yours, and offers no My entries, for a viewer whose team has no entry on the board', async () => {
    getLeagueMock.mockResolvedValue({ data: { ...bracketLeagueContextFixture(), squadMembership: null } });
    renderBoard(contest, readOf());
    await waitFor(() => expect(getLeagueMock).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });

    expect(screen.queryByText('Yours')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-leaderboard-my-entries')).not.toBeInTheDocument();
  });

  it('shows every row it is given, with no pages', () => {
    const board = bracketLeaderboardFixture();
    renderBoard(contest, readOf({ ...board, entries: Array.from({ length: 60 }, (_, index) => ({ ...board.entries[0], id: `row-${String(index)}` })) }));

    expect(screen.getAllByTestId(/^bracket-leaderboard-row-row-\d+$/)).toHaveLength(60);
    expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument();
  });

  it('says what the final scored once it is played, since tiebreakers are measured against it', () => {
    renderBoard(contest, readOf(bracketLeaderboardFixture({ finalTotalPoints: 138 })));

    expect(screen.getByTestId('bracket-leaderboard-final-total')).toHaveTextContent('The final scored 138 total points');
  });

  it('says the last game\'s score is the one measured when the final is a best-of series, never the final\'s games won', () => {
    renderBoard(contest, readOf(bracketLeaderboardFixture({ finalTotalPoints: 212, tiebreakerSeriesFormat: 'BEST_OF' })));

    expect(screen.getByTestId('bracket-leaderboard-final-total')).toHaveTextContent('The last game of the final scored 212 total points: tiebreakers are measured against it.');
  });

  it('says a cancelled event scores nothing, with no settled note and no winners, once the contest is final', () => {
    const board = bracketLeaderboardFixture();
    renderBoard({ ...contest, status: 'COMPLETED' }, readOf({ ...board, eventCancelled: true, events: board.events.map((event) => ({ ...event, status: 'CANCELLED' })) }));

    expect(screen.getByTestId('contest-schedule-notice')).toHaveTextContent('March Madness cancelled: no points.');
    expect(screen.queryByTestId('contest-leaderboard-settled-note')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-winners')).not.toBeInTheDocument();
  });

  it('says so when nobody submitted a bracket', () => {
    renderBoard(contest, readOf(bracketLeaderboardFixture({ entries: [] })));

    expect(screen.getByTestId('bracket-leaderboard-table')).toHaveTextContent('No brackets were submitted in this contest.');
  });
});

describe('Leaderboard while its read is not there', () => {
  const contest = bracketContestFixture({ status: 'ACTIVE' });
  const search = { search: '', onSearch: vi.fn() };
  const reads = (waiting: Omit<ReturnType<typeof answeredRead<undefined>>, 'error'> & { error: Error | null }): [string, LeaderboardRead][] => {
    const both = { whole: waiting, shown: waiting };
    return [
      ['a lineup', { kind: LeaderboardKind.ROSTER, ...both, ...search, onShowEvent: vi.fn() }],
      ['a pick\'em', { kind: LeaderboardKind.PICK_EM, ...both, ...search }],
      ['a survivor', { kind: LeaderboardKind.SURVIVOR, ...both, ...search }],
      ['a bracket', { kind: LeaderboardKind.BRACKET, ...both }],
    ];
  };

  it.each(reads({ ...answeredRead(undefined), isLoading: true }))('says %s board is loading', (_, read) => {
    renderBoard(contest, read);

    expect(screen.getByText('Loading contest leaderboard...')).toBeInTheDocument();
  });

  it.each(reads({ ...answeredRead(undefined), isError: true, error: new ApiError({ error: { code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN', kind: 'CONFLICT', message: 'Picks are hidden.' } }) }))('says why %s board is refused before its event starts', (_, read) => {
    renderBoard(contest, read);

    expect(screen.getByTestId('contest-leaderboard-error-CONTEST_LEADERBOARD_PICKS_HIDDEN')).toHaveTextContent('Scores appear once picks are revealed.');
  });
});
