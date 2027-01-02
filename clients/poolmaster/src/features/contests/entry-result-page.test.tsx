import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ApiErrorKind } from '@poolmaster/contract';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes, useLocation } from 'react-router';
import { DataMemoryRouter } from '@/test/data-memory-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContestDetailDto, ContestEntryDetailDto, ContestEntryStandingDetailDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { ContestEntryPage } from './contest-entry-page';
import { bracketContestFixture, bracketEntryFixture, bracketLeagueContextFixture, bracketStandingFixture, openedRowGames } from './test/bracket-fixtures';
import { tournamentBracket } from './test/bracket-tournament-fixture';
import { pickEmContestFixture, pickEmEntryFixture, pickEmWeekFixture } from './test/pick-em-fixtures';
import { pickEmPicks, rosterPicks, standingPick, standingWith, survivorPicks } from './test/entry-standing-fixtures';
import { TOURNAMENT_ROUND_SLOTS, eventRoundsResponse } from './test/round-slots';
import { squaresContestFixture } from './test/squares-fixtures';

// #4105: an entry has one page. While the API says its viewer can change the shown slot's picks it
// is the pick screen; otherwise it is how the entry is doing there, from the one read of an entry.

const mocks = vi.hoisted(() => ({
  getContest: vi.fn(),
  getContestEntry: vi.fn(),
  getContestEntryStanding: vi.fn(),
  getContestStatus: vi.fn(),
  getGamePicks: vi.fn(),
  getLeague: vi.fn(),
  getSelectionState: vi.fn(),
  listEventRounds: vi.fn(),
}));

bindApiMocks(mocks);

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, isRootAdmin: false, user: { id: 'user-1', isRootAdmin: false }, clearSession: vi.fn() }),
}));

function ContestDestination() {
  const { pathname, search } = useLocation();
  return <div data-testid="contest-destination">{`${pathname}${search}`}</div>;
}

const REVEALED = { status: 'IN_PROGRESS' as const, startDate: '2026-01-10T18:00:00.000Z' };
const event = (sportEventId: string, overrides: Partial<ContestDetailDto['sportEvents'][number]> = {}): ContestDetailDto['sportEvents'][number] => ({
  sportEventId, name: sportEventId, weekName: null, startDate: '2099-01-10T18:00:00.000Z', endDate: null, status: 'SCHEDULED', participantType: 'TEAM', scoringFamily: 'HEAD_TO_HEAD', tierSetSeasonSlotId: null, ...overrides,
});

/** entry-2, another member's, with results on its one slot unless `overrides` say otherwise. */
function entryDetail(overrides: Partial<ContestEntryDetailDto> = {}): ContestEntryDetailDto {
  const { entry } = bracketEntryFixture('entry-2');
  return { ...entry, slots: [{ contestSeasonSlotId: 'contest-slot-event-1', status: 'SUBMITTED', editRefusal: 'NOT_OWN_ENTRY' }], resultSlotIds: ['contest-slot-event-1'], ...overrides };
}

function renderEntry({ contest, entry = entryDetail(), standing }: { contest: ContestDetailDto; entry?: ContestEntryDetailDto; standing?: ContestEntryStandingDetailDto }) {
  mocks.getContest.mockResolvedValue({ data: { contest } });
  mocks.getContestEntry.mockResolvedValue({ data: { contestId: 'contest-1', entry } });
  if (standing) mocks.getContestEntryStanding.mockResolvedValue({ data: standing });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })}>
      <DataMemoryRouter initialEntries={[`/league/BIGDAWGS/contests/contest-1/entries/${entry.id}`]}>
        <Routes>
          <Route element={<ContestEntryPage />} path="/league/:leagueCode/contests/:contestId/entries/:entryId" />
          <Route element={<ContestDestination />} path="/league/:leagueCode/contests/:contestId" />
        </Routes>
      </DataMemoryRouter>
    </QueryClientProvider>,
  );
}

const refusal = (code: string, kind: ApiErrorKind) => ({ error: { error: { code, kind, message: 'Refused.' } } });

beforeEach(() => {
  mocks.getLeague.mockResolvedValue({ data: bracketLeagueContextFixture() });
  // Nothing about the contest changes while a test watches it.
  mocks.getContestStatus.mockResolvedValue(refusal('INTERNAL_ERROR', 'INTERNAL'));
});

afterEach(() => {
  vi.useRealTimers();
  for (const mock of Object.values(mocks)) mock.mockReset();
});

describe('An entry\'s page once its picks have closed', () => {
  const liveLineup = (overrides: Partial<ContestDetailDto> = {}) => bracketContestFixture({
    sport: 'GOLF', status: 'ACTIVE', contestType: 'TIERED', contestFormat: 'ROSTER', entryMethod: 'LINEUP',
    sportEvents: [event('event-1', { ...REVEALED, participantType: 'INDIVIDUAL', scoringFamily: 'STROKE_PLAY' })],
    ...overrides,
  });
  const liveBracket = () => bracketContestFixture({ status: 'ACTIVE', sportEvents: [event('event-1', REVEALED)] });

  it('shows whose bracket it is, where it stands and every pick read-only, from the one standing read and no pick sheet', async () => {
    renderEntry({ contest: liveBracket(), standing: bracketStandingFixture() });

    expect(await screen.findByTestId('entry-result-place')).toHaveTextContent('1st');
    expect(screen.getByRole('heading', { name: 'Chalk All The Way' })).toBeInTheDocument();
    expect(screen.getByTestId('entry-result-page-header-meta')).toHaveTextContent('Derek’s Great Golf Guys');
    expect(screen.getByTestId('entry-result-total')).toHaveTextContent('12');
    expect(screen.getByTestId('entry-result-max')).toHaveTextContent('20');
    expect(screen.getByTestId('entry-result-champion')).toHaveTextContent('Duke');
    expect(within(screen.getByTestId('bracket-board')).queryByRole('button', { pressed: false })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'National Championship' }));
    expect(screen.getByTestId('bracket-champion')).toHaveTextContent('Duke');
    expect(screen.getByTestId('bracket-champion')).not.toHaveTextContent('Your champion');
    expect(screen.getByTestId('bracket-view-tiebreaker')).toHaveTextContent('Tiebreaker: 141 total points in the final.');
    expect(screen.queryByText('Yours')).not.toBeInTheDocument();
    expect(mocks.getContestEntryStanding.mock.calls.map(([call]) => call as unknown)).toEqual([
      expect.objectContaining({ path: { contestId: 'contest-1', entryId: 'entry-2' }, query: { contestSeasonSlotId: 'contest-slot-event-1' } }),
    ]);
    expect(mocks.getGamePicks).not.toHaveBeenCalled();
  });

  it('heads a bracket entry\'s picks "Bracket"', async () => {
    renderEntry({ contest: liveBracket(), standing: bracketStandingFixture() });

    const picks = await screen.findByTestId('entry-result-picks');
    expect(within(picks).getByRole('heading', { level: 3, name: 'Bracket' })).toBeInTheDocument();
  });

  it('marks the viewer\'s own bracket as theirs, a shared place with a T, and a champion who is out as wrong', async () => {
    const standing = bracketStandingFixture({ id: 'entry-1', position: 2, tied: true });
    if (standing.standing.kind !== 'BRACKET' || standing.standing.champion === null) throw new Error('expected a bracket with a champion');
    renderEntry({
      contest: liveBracket(),
      entry: entryDetail({ id: 'entry-1', name: 'Derek’s Bracket' }),
      standing: { ...standing, standing: { ...standing.standing, champion: { ...standing.standing.champion, outcome: 'BUSTED' } } },
    });

    expect(await screen.findByTestId('entry-result-place')).toHaveTextContent('T2');
    expect(screen.getByText('Yours')).toBeInTheDocument();
    expect(screen.getByTestId('entry-result-champion')).toHaveAttribute('data-mark', 'wrong');
    fireEvent.click(screen.getByRole('radio', { name: 'National Championship' }));
    expect(screen.getByTestId('bracket-champion')).toHaveAttribute('data-out', 'true');
  });

  it('opens the bracket on a phone at the round the answer says it is on', async () => {
    const { currentRoundNumber, games } = tournamentBracket({ playedRounds: 1 });
    renderEntry({
      contest: liveBracket(),
      standing: bracketStandingFixture({ picks: { kind: 'BRACKET', currentRoundNumber, games: openedRowGames(games), tiebreakerSeriesFormat: 'SINGLE_GAME', tiebreakerValue: null } }),
    });

    await screen.findByTestId('bracket-board');
    expect(screen.getAllByTestId('bracket-round-nav-shown').map((round) => round.textContent)).toEqual(['Round of 32', 'Sweet 16']);
  });

  it('shows a dash for a place, points and champion the entry does not have yet', async () => {
    renderEntry({
      contest: liveBracket(),
      standing: bracketStandingFixture({ position: null, displayPosition: null, totalText: null, standing: { kind: 'BRACKET', maxPossiblePoints: 0, champion: null } }),
    });

    expect(await screen.findByTestId('entry-result-place')).toHaveTextContent('—');
    expect(screen.getByTestId('entry-result-total')).toHaveTextContent('—');
    expect(screen.queryByTestId('entry-result-champion')).not.toBeInTheDocument();
  });

  it('shows a lineup\'s picks with their scores, what a dropped pick means and what the lineup cost', async () => {
    renderEntry({
      contest: bracketContestFixture({ sport: 'GOLF', status: 'ACTIVE', contestType: 'BUDGET_PICK', contestFormat: 'ROSTER', entryMethod: 'LINEUP', sportEvents: [event('event-1', { ...REVEALED, participantType: 'INDIVIDUAL', scoringFamily: 'STROKE_PLAY' })] }),
      standing: standingWith(rosterPicks({
        spend: { spent: 48500, salaryCap: 50000 },
        picks: [standingPick({ tierNumber: null, price: 9500 }), standingPick({ pickId: 'pick-2', participantName: 'Rory McIlroy', isDropped: true })],
      }), { totalText: '-12' }),
    });

    expect(await screen.findByTestId('entry-standing-lineup')).toHaveTextContent('Scottie Scheffler');
    expect(screen.getByTestId('entry-result-total')).toHaveTextContent('-12');
    expect(screen.getByTestId('entry-standing-spend')).toHaveTextContent('Spent $48,500 of $50,000');
    expect(screen.getByTestId('contest-leaderboard-dropped-note')).toBeInTheDocument();
  });

  it('says what a lineup spent alone where its contest has no cap, and what an unplayed round counts', async () => {
    const rounds = [1, 2].map((roundNumber) => ({ roundNumber, status: 'FINISHED' as const, periodsCompleted: 18, scoreText: '68' }));
    renderEntry({
      contest: liveLineup({ contestType: 'BUDGET_PICK' }),
      standing: standingWith(rosterPicks({
        spend: { spent: 48500, salaryCap: null },
        picks: [standingPick({ golf: { rounds, currentRoundNumber: 2, unplayedRoundNumbers: [3] } })],
      })),
    });

    expect(await screen.findByTestId('entry-standing-spend')).toHaveTextContent(/^Spent \$48,500$/);
    expect(screen.getByTestId('entry-result-picks')).toHaveTextContent('+8');
  });

  it('says a lineup with no scored pick has none yet, in place of an empty table', async () => {
    renderEntry({ contest: liveLineup(), standing: standingWith(rosterPicks({ picks: [] })) });

    expect(await screen.findByTestId('entry-standing-no-picks')).toHaveTextContent('This entry has no scored picks yet.');
    expect(screen.queryByTestId('entry-standing-lineup')).not.toBeInTheDocument();
  });

  it('tells a lineup of teams by the names of the rounds they played, never by number while those are still loading', async () => {
    let answerRounds: (answer: unknown) => void = () => undefined;
    mocks.listEventRounds.mockReturnValue(new Promise((resolve) => { answerRounds = resolve; }));
    renderEntry({
      contest: liveLineup({ picksPlayers: false, sport: 'BASKETBALL', sportEvents: [event('event-1', REVEALED)] }),
      standing: standingWith(rosterPicks({
        picks: [standingPick({
          participantName: 'Duke',
          golf: null,
          knockout: { wins: 1, upsetBonusPoints: 0, standing: 'OUT', outInRoundNumber: 3, games: [{ roundNumber: 3, opponent: { name: 'Texas', shortName: 'TEX' }, outcome: 'LOST' }], nextGame: null },
        })],
      })),
    });

    await waitFor(() => expect(mocks.listEventRounds).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('entry-result-picks')).not.toHaveTextContent('Round 3');
    answerRounds(eventRoundsResponse('event-1', TOURNAMENT_ROUND_SLOTS));

    expect(await screen.findByTestId('contest-leaderboard-pick-status-entry-2-pick-1')).toHaveTextContent('Out · Sweet 16');
    expect(mocks.listEventRounds).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'event-1' } }));
  });

  it.each([['Player', true], ['Team', false]])('heads the picks %s when picksPlayers is %s, in the one sport whose competitors are teams', async (heading, picksPlayers) => {
    renderEntry({
      contest: bracketContestFixture({ picksPlayers, sport: 'BASKETBALL', status: 'ACTIVE', contestType: 'TIERED', contestFormat: 'ROSTER', entryMethod: 'LINEUP', sportEvents: [event('event-1', REVEALED)] }),
      standing: standingWith(rosterPicks()),
    });

    expect(await screen.findByTestId('contest-leaderboard-column-headers')).toHaveTextContent(`Pos${heading}Tot`);
  });

  it('says an entry with no standing may not have been submitted, with nothing to try again', async () => {
    mocks.getContestEntryStanding.mockResolvedValue(refusal('CONTEST_ENTRY_NOT_FOUND', 'NOT_FOUND'));
    renderEntry({ contest: liveBracket() });

    expect(await screen.findByTestId('entry-result-error')).toHaveTextContent('This entry has no results. It may not have been submitted.');
    expect(screen.queryByRole('button', { name: /again/i })).not.toBeInTheDocument();
  });

  it('says picks are not revealed yet, with no retry, when the standing is refused before then', async () => {
    mocks.getContestEntryStanding.mockResolvedValue(refusal('CONTEST_LEADERBOARD_PICKS_HIDDEN', 'CONFLICT'));
    renderEntry({ contest: liveBracket() });

    const hidden = await screen.findByTestId('entry-result-error');
    expect(hidden).toHaveTextContent('Scores appear once picks are revealed.');
    expect(within(hidden).queryByRole('button')).not.toBeInTheDocument();
  });

  it('reads the standing again from Try again once its read has kept failing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.getContestEntryStanding.mockResolvedValue(refusal('INTERNAL_ERROR', 'INTERNAL'));
    renderEntry({ contest: liveBracket() });
    await screen.findByTestId('entry-result-loading');
    await act(() => vi.advanceTimersByTimeAsync(60_000));

    const failed = screen.getByTestId('entry-result-error');
    mocks.getContestEntryStanding.mockResolvedValue({ data: bracketStandingFixture() });
    fireEvent.click(within(failed).getByRole('button'));

    expect(await screen.findByTestId('entry-result-place')).toHaveTextContent('1st');
  });

  it('offers the way back and no retry for an entry the contest does not have', async () => {
    renderEntry({ contest: liveBracket() });
    mocks.getContestEntry.mockResolvedValue(refusal('CONTEST_ENTRY_NOT_FOUND', 'NOT_FOUND'));

    const missing = await screen.findByTestId('contest-entry-not-found');
    expect(within(missing).getByRole('link', { name: 'Back to Big Dawgs Bracket' })).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-1');
    expect(within(missing).queryByRole('button')).not.toBeInTheDocument();
  });

  it('says the contest cannot be found, with the way back to the league, when its read says so', async () => {
    renderEntry({ contest: liveBracket() });
    mocks.getContest.mockResolvedValue(refusal('CONTEST_NOT_FOUND', 'NOT_FOUND'));

    const notFound = await screen.findByTestId('contest-entry-not-found');
    expect(within(notFound).getByRole('link', { name: 'Back to the league' })).toHaveAttribute('href', '/league/BIGDAWGS');
  });

  it('opens a squares entry on the contest\'s own board, asking for no entry\'s standing', async () => {
    renderEntry({ contest: squaresContestFixture({ status: 'ACTIVE' }), entry: entryDetail({ id: 'entry-7' }) });

    expect(await screen.findByTestId('contest-destination')).toHaveTextContent('/league/BIGDAWGS/contests/contest-1?entry=entry-7');
    expect(mocks.getContestEntryStanding).not.toHaveBeenCalled();
  });
});

describe('An entry\'s page before its picks are revealed', () => {
  const closedLineup = (overrides: Partial<ContestDetailDto> = {}) => bracketContestFixture({ sport: 'GOLF', status: 'OPEN', contestType: 'TIERED', contestFormat: 'ROSTER', entryMethod: 'LINEUP', sportEvents: [event('event-1')], ...overrides });

  const closedOwn = (overrides: Partial<ContestEntryDetailDto> = {}) => entryDetail({
    id: 'entry-1', slots: [{ contestSeasonSlotId: 'contest-slot-event-1', status: 'SUBMITTED', editRefusal: 'LOCKED' }], resultSlotIds: [], ...overrides,
  });

  it('shows another member\'s entry as its name and team alone, and asks for no picks', async () => {
    renderEntry({ contest: closedLineup(), entry: entryDetail({ resultSlotIds: [] }) });

    expect(await screen.findByTestId('entry-result-no-results')).toHaveTextContent('This entry’s picks stay hidden until the event starts.');
    expect(screen.getByRole('heading', { name: 'Chalk All The Way' })).toBeInTheDocument();
    expect(screen.getByTestId('entry-result-page-header-meta')).toHaveTextContent('Derek’s Great Golf Guys');
    expect(screen.queryByTestId('entry-result-picks')).not.toBeInTheDocument();
    for (const read of [mocks.getContestEntryStanding, mocks.getSelectionState, mocks.getGamePicks]) expect(read).not.toHaveBeenCalled();
  });

  it('shows the viewer their own closed lineup from the entry\'s read, there being no standing yet', async () => {
    renderEntry({
      contest: closedLineup(),
      entry: closedOwn({
        lineupValue: 'TIER',
        lineups: [{ sportEventId: 'event-1', spend: null, picks: [{ pickId: 'pick-1', sportEventId: 'event-1', participantId: 'participant-1', participantName: 'Scottie Scheffler', tierNumber: 1, price: null } as ContestEntryDetailDto['lineups'][number]['picks'][number]] }],
      }),
    });

    expect(await screen.findByTestId('contest-entry-pick-entry-1-participant-1')).toHaveTextContent('Scottie Scheffler Tier 1');
    expect(screen.getByTestId('entry-result-picks')).toHaveTextContent('Picks');
    expect(screen.queryByRole('button', { name: /Scheffler/ })).not.toBeInTheDocument();
    expect(mocks.getContestEntryStanding).not.toHaveBeenCalled();
  });

  it.each([
    ['TIER', { tierNumber: 1, price: null }, /^PicksTier/, 'Scottie Scheffler Tier 1'],
    ['PRICE', { tierNumber: null, price: 9500 }, /^PicksPrice/, 'Scottie Scheffler Price $9,500'],
  ] as const)('heads saved picks with what %s shows and gives each pick that value, a price in dollars', async (lineupValue, value, heading, row) => {
    renderEntry({
      contest: closedLineup(),
      entry: closedOwn({
        lineupValue,
        lineups: [{ sportEventId: 'event-1', spend: null, picks: [{ pickId: 'pick-1', sportEventId: 'event-1', participantId: 'participant-1', participantName: 'Scottie Scheffler', ...value } as ContestEntryDetailDto['lineups'][number]['picks'][number]] }],
      }),
    });

    expect(await screen.findByTestId('contest-entry-pick-entry-1-participant-1')).toHaveTextContent(row);
    expect(screen.getByTestId('entry-result-picks')).toHaveTextContent(heading);
  });

  it('shows the viewer their drawn entry from its standing, which the draw reveals before the event starts, with nothing to rename or submit', async () => {
    renderEntry({
      contest: closedLineup({ contestType: 'RANDOM_DRAW', drawnAt: '2099-01-08T15:00:00.000Z' }),
      entry: closedOwn({ slots: [{ contestSeasonSlotId: 'contest-slot-event-1', status: 'SUBMITTED', editRefusal: 'DRAWN' }], resultSlotIds: ['contest-slot-event-1'] }),
      standing: standingWith(rosterPicks()),
    });

    expect(await screen.findByTestId('entry-result-picks')).toBeInTheDocument();
    expect(screen.queryByTestId('entry-result-no-results')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-entry-name-input')).not.toBeInTheDocument();
    expect(mocks.getSelectionState).not.toHaveBeenCalled();
  });

  it.each([
    ['the picks have locked', 'LOCKED', 'Picks are locked. Scores appear once picks are revealed.'],
    ['the event has no lock yet', 'NO_LOCK_YET', 'Opens once the game time is set'],
    ['it was never submitted', 'NOT_SUBMITTED_IN_TIME', 'Not submitted before entries closed.'],
  ] as const)('tells the viewer why there is nothing in their own bracket to pick or read when %s, reading no standing', async (_state, editRefusal, words) => {
    renderEntry({
      contest: closedLineup({ contestType: 'BRACKET', contestFormat: 'PREDICTION', entryMethod: 'BRACKET' }),
      entry: closedOwn({ slots: [{ contestSeasonSlotId: 'contest-slot-event-1', status: 'DRAFT', editRefusal }] }),
    });

    expect(await screen.findByTestId('entry-result-no-results')).toHaveTextContent(words);
    expect(mocks.getContestEntryStanding).not.toHaveBeenCalled();
  });
});

describe('A weekly entry\'s page', () => {
  const weeks = { sportEvents: [event('week-1', { ...REVEALED, name: 'Week 1' }), event('week-2', { name: 'Week 2' })], status: 'ACTIVE' as const };
  const weeklyEntry = (overrides: Partial<ContestEntryDetailDto> = {}) => ({
    ...pickEmEntryFixture('entry-1').entry,
    slots: [
      { contestSeasonSlotId: 'contest-slot-week-1', status: 'SUBMITTED' as const, editRefusal: 'LOCKED' as const },
      { contestSeasonSlotId: 'contest-slot-week-2', status: 'DRAFT' as const, editRefusal: null },
    ],
    shownSlotId: 'contest-slot-week-2',
    resultSlotIds: ['contest-slot-week-1'],
    ...overrides,
  });

  it('opens on the week the API names as the pick screen, and turns to a played week as its result, reading that week only then', async () => {
    mocks.getGamePicks.mockResolvedValue({ data: pickEmWeekFixture() });
    renderEntry({ contest: pickEmContestFixture(weeks), entry: weeklyEntry(), standing: standingWith(pickEmPicks({ tiebreakerValue: 45 }), { slotResult: { displayPosition: 'T1', totalText: '1' } }) });

    await screen.findByTestId('pick-em-entry-page');
    expect(mocks.getContestEntryStanding).not.toHaveBeenCalled();
    fireEvent.change(await screen.findByTestId('pick-em-week-switcher'), { target: { value: 'contest-slot-week-1' } });

    const picks = await screen.findByTestId('entry-standing-pick-em');
    expect(screen.queryByTestId('pick-em-entry-page')).not.toBeInTheDocument();
    expect(within(picks).getByTestId('entry-standing-game-week2-game-1-pick-entry-2')).toHaveAttribute('data-outcome', 'CORRECT');
    expect(within(picks).getByTestId('entry-standing-game-week2-game-2-pick-entry-2')).toHaveAttribute('data-outcome', 'BUSTED');
    expect(screen.getByTestId('entry-result-right')).toHaveTextContent('1');
    expect(screen.getByTestId('entry-result-slot-item')).toHaveTextContent('Week 1T1 · 1');
    expect(screen.getByTestId('entry-standing-tiebreaker')).toHaveTextContent('45');
    expect(screen.getByTestId('pick-em-week-switcher')).toHaveValue('contest-slot-week-1');
    expect(mocks.getGamePicks).toHaveBeenCalledTimes(1);
  });

  it('shows a confidence week\'s picks each with its value under it', async () => {
    const week = pickEmPicks();
    renderEntry({
      contest: pickEmContestFixture(weeks),
      entry: weeklyEntry({ shownSlotId: 'contest-slot-week-1' }),
      standing: standingWith({ ...week, picks: week.picks.map((pick, index) => ({ ...pick, confidence: 16 - index })) }),
    });

    expect(await screen.findByTestId('entry-standing-game-week2-game-1')).toHaveTextContent('16');
    expect(screen.getByText('Confidence 16')).toBeInTheDocument();
  });

  it('shows a dash for the points of a pick whose game is not over', async () => {
    const [won, playing] = pickEmPicks().picks;
    renderEntry({
      contest: pickEmContestFixture(weeks),
      entry: weeklyEntry({ shownSlotId: 'contest-slot-week-1' }),
      standing: standingWith(pickEmPicks({ picks: [won, { ...playing, outcome: 'PENDING', points: null }] })),
    });

    expect(await screen.findByTestId('entry-standing-game-week2-game-1-points')).toHaveTextContent('1');
    expect(screen.getByTestId('entry-standing-game-week2-game-2-points')).toHaveTextContent('—');
  });

  it('says a submitted week has no picks to show while every one still waits for its game to start', async () => {
    renderEntry({
      contest: pickEmContestFixture(weeks),
      entry: weeklyEntry({ shownSlotId: 'contest-slot-week-1' }),
      standing: standingWith(pickEmPicks({ picks: [] })),
    });

    expect(await screen.findByTestId('entry-standing-no-picks')).toHaveTextContent('No picks to show here yet.');
  });

  it('says a week closed before the entry submitted it scores nothing', async () => {
    renderEntry({
      contest: pickEmContestFixture(weeks),
      entry: weeklyEntry({ shownSlotId: 'contest-slot-week-1', slots: [{ contestSeasonSlotId: 'contest-slot-week-1', status: 'DRAFT', editRefusal: 'NOT_SUBMITTED_IN_TIME' }] }),
      standing: standingWith(pickEmPicks({ picks: [] }), { slotMissed: true }),
    });

    expect(await screen.findByTestId('entry-result-missed-week')).toHaveTextContent('Not submitted before entries closed · scores nothing');
    expect(screen.queryByTestId('entry-result-picks')).not.toBeInTheDocument();
  });

  it.each([
    ['a lost life', survivorPicks(), true, 'KC at BUF', '✗ Lost 20–\u206024 · Life lost', 'In'],
    ['the week it went out', survivorPicks({ outcome: 'ELIMINATED' }), false, 'KC at BUF', '✗ Lost 20–\u206024 · Out', 'Out'],
    ['a week it missed', survivorPicks({ outcome: 'ELIMINATED', pick: null }), false, 'No pick', '✗ No pick · Out', 'Out'],
  ])('shows a survivor entry %s: its game, how it went, and whether it is still in', async (_name, picks, alive, game, result, status) => {
    renderEntry({
      contest: pickEmContestFixture({ ...weeks, contestType: 'SURVIVOR' }),
      entry: weeklyEntry({ shownSlotId: 'contest-slot-week-1' }),
      // A missed week is the API's answer for a survivor too; its body says how the week cost it.
      standing: standingWith(picks, { slotMissed: picks.pick === null, totalText: '0', standing: { kind: 'SURVIVOR', alive, eliminatedInSlotId: null, livesLeft: null, currentWeekPick: null } }),
    });

    expect(await screen.findByTestId('entry-standing-survivor')).toHaveTextContent(`${game}${result}`);
    expect(screen.getByTestId('entry-result-status')).toHaveTextContent(new RegExp(`^${status}$`));
  });

  it('shows the viewer their own survivor week to come, with no pick in it', async () => {
    renderEntry({
      contest: pickEmContestFixture({ ...weeks, contestType: 'SURVIVOR' }),
      entry: weeklyEntry({ slots: [{ contestSeasonSlotId: 'contest-slot-week-2', status: 'DRAFT', editRefusal: 'ENTRY_OUT' }], resultSlotIds: ['contest-slot-week-1', 'contest-slot-week-2'] }),
      standing: standingWith(survivorPicks({ outcome: null, pick: null })),
    });

    expect(await screen.findByTestId('entry-standing-no-picks')).toHaveTextContent('No pick');
  });

  it('says another member\'s survivor pick is hidden until its game kicks off, and says it once', async () => {
    renderEntry({
      contest: pickEmContestFixture({ ...weeks, contestType: 'SURVIVOR' }),
      entry: weeklyEntry({ id: 'entry-2', shownSlotId: 'contest-slot-week-1' }),
      standing: standingWith(survivorPicks({ outcome: 'PENDING', pick: null })),
    });

    const week = await screen.findByTestId('entry-standing-survivor');
    expect(week).toHaveTextContent(/^Hidden until kickoff$/);
    expect(within(week).queryByTestId('entry-standing-survivor-result')).not.toBeInTheDocument();
  });

  it.each([
    ['its games have no time yet', 'NO_LOCK_YET', 'Opens once the game time is set'],
    ['the entry went out before it, though its games have no time either', 'ENTRY_OUT', 'This entry is out, so it makes no more picks.'],
  ] as const)('says why the viewer\'s own week with no results cannot be picked when %s, reading no standing', async (_state, editRefusal, words) => {
    renderEntry({
      contest: pickEmContestFixture({ ...weeks, contestType: 'SURVIVOR' }),
      entry: weeklyEntry({ slots: [{ contestSeasonSlotId: 'contest-slot-week-2', status: 'DRAFT', editRefusal }] }),
    });

    expect(await screen.findByTestId('entry-result-no-results')).toHaveTextContent(words);
    expect(mocks.getContestEntryStanding).not.toHaveBeenCalled();
  });

  it('turns a two-event lineup to the event already played, leaving out one still to start', async () => {
    const events = [event('race-1', { ...REVEALED, name: 'Race 1' }), event('race-2', { ...REVEALED, name: 'Race 2' }), event('race-3', { name: 'Race 3' })];
    renderEntry({
      contest: bracketContestFixture({ sport: 'GOLF', status: 'ACTIVE', contestType: 'TIERED', contestFormat: 'ROSTER', entryMethod: 'LINEUP', sportEvents: events }),
      entry: entryDetail({ slots: [{ contestSeasonSlotId: 'contest-slot-race-1', status: 'SUBMITTED', editRefusal: 'LOCKED' }], shownSlotId: 'contest-slot-race-2', resultSlotIds: ['contest-slot-race-1', 'contest-slot-race-2'] }),
      standing: standingWith(rosterPicks()),
    });

    const switcher = await screen.findByTestId('entry-result-event-switcher');
    expect(within(switcher).getAllByRole('option')).toHaveLength(2);
    fireEvent.change(switcher, { target: { value: 'race-1' } });

    await waitFor(() => expect(mocks.getContestEntryStanding).toHaveBeenLastCalledWith(expect.objectContaining({ query: { contestSeasonSlotId: 'contest-slot-race-1' } })));
  });

  it('offers a lineup only the events the API lists results for, in its order, though a third event is also under way', async () => {
    const events = [event('race-1', { ...REVEALED, name: 'Race 1' }), event('race-2', { ...REVEALED, name: 'Race 2' }), event('race-3', { ...REVEALED, name: 'Race 3' })];
    renderEntry({
      contest: bracketContestFixture({ sport: 'GOLF', status: 'ACTIVE', contestType: 'TIERED', contestFormat: 'ROSTER', entryMethod: 'LINEUP', sportEvents: events }),
      entry: entryDetail({ slots: [{ contestSeasonSlotId: 'contest-slot-race-1', status: 'SUBMITTED', editRefusal: 'LOCKED' }], shownSlotId: 'contest-slot-race-3', resultSlotIds: ['contest-slot-race-3', 'contest-slot-race-1'] }),
      standing: standingWith(rosterPicks()),
    });

    const switcher = await screen.findByTestId('entry-result-event-switcher');
    expect(within(switcher).getAllByRole<HTMLOptionElement>('option').map((option) => option.value)).toEqual(['race-3', 'race-1']);
  });

  it('offers an event once though the API lists two of its slots', async () => {
    const events = [event('race-1', { ...REVEALED, name: 'Race 1' }), event('race-2', { ...REVEALED, name: 'Race 2' })];
    const contest = bracketContestFixture({ sport: 'GOLF', status: 'ACTIVE', contestType: 'TIERED', contestFormat: 'ROSTER', entryMethod: 'LINEUP', sportEvents: events });
    const [first] = contest.coveredSlots;
    renderEntry({
      // Race 1 is played over two covered slots.
      contest: { ...contest, coveredSlots: [...contest.coveredSlots, { ...first, contestSeasonSlotId: 'contest-slot-race-1-day-2', seasonSlotId: 'slot-race-1-day-2' }] },
      entry: entryDetail({ slots: [{ contestSeasonSlotId: 'contest-slot-race-1', status: 'SUBMITTED', editRefusal: 'LOCKED' }], shownSlotId: 'contest-slot-race-1', resultSlotIds: ['contest-slot-race-1', 'contest-slot-race-1-day-2', 'contest-slot-race-2'] }),
      standing: standingWith(rosterPicks()),
    });

    const switcher = await screen.findByTestId('entry-result-event-switcher');
    expect(within(switcher).getAllByRole<HTMLOptionElement>('option').map((option) => option.value)).toEqual(['race-1', 'race-2']);
  });

  it('sends a link to an entry of boxes to the contest\'s page with the entry named, without reading an entry that is not there to read', async () => {
    mocks.getContestEntry.mockResolvedValue(refusal('CONTEST_ENTRY_NOT_FOUND', 'NOT_FOUND'));
    mocks.getContest.mockResolvedValue({ data: { contest: bracketContestFixture({ entryMethod: 'BOXES' }) } });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })}>
        <DataMemoryRouter initialEntries={['/league/BIGDAWGS/contests/contest-1/entries/entry-gone']}>
          <Routes>
            <Route element={<ContestEntryPage />} path="/league/:leagueCode/contests/:contestId/entries/:entryId" />
            <Route element={<ContestDestination />} path="/league/:leagueCode/contests/:contestId/*" />
          </Routes>
        </DataMemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId('contest-destination')).toHaveTextContent('entry=entry-gone');
    expect(screen.queryByText('Refused.')).not.toBeInTheDocument();
  });
});

describe('How often an entry\'s page reads', () => {
  const contest = (status: 'ACTIVE' | 'COMPLETED') => bracketContestFixture({ status, sportEvents: [event('event-1', REVEALED)] });

  it('reads a settled entry once and its standing once, and nothing more however long the page is open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderEntry({ contest: contest('COMPLETED'), standing: bracketStandingFixture({ checkAgainAt: null }) });
    await screen.findByTestId('entry-result-place');

    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));

    expect(mocks.getContestEntry).toHaveBeenCalledTimes(1);
    expect(mocks.getContestEntryStanding).toHaveBeenCalledTimes(1);
    expect(mocks.getContest).toHaveBeenCalledTimes(1);
  });

  it('reads a live entry\'s standing again by itself when the first read fails, so it never waits on Try again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.getContestEntryStanding.mockResolvedValueOnce(refusal('INTERNAL_ERROR', 'INTERNAL'));
    renderEntry({ contest: contest('ACTIVE') });
    await screen.findByTestId('entry-result-loading');
    mocks.getContestEntryStanding.mockResolvedValue({ data: bracketStandingFixture() });
    await act(() => vi.advanceTimersByTimeAsync(5_000));

    expect(await screen.findByTestId('entry-result-place')).toHaveTextContent('1st');
    expect(mocks.getContestEntryStanding).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['an entry never submitted', 'CONTEST_ENTRY_NOT_FOUND', 'NOT_FOUND', 'entry-result-error'],
    ['picks not revealed yet', 'CONTEST_LEADERBOARD_PICKS_HIDDEN', 'CONFLICT', 'entry-result-error'],
  ] as const)('reads the standing once when the answer is %s, since another read says the same', async (_case, code, kind, testId) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.getContestEntryStanding.mockResolvedValue(refusal(code, kind));
    renderEntry({ contest: contest('ACTIVE') });
    await screen.findByTestId(testId);

    await act(() => vi.advanceTimersByTimeAsync(60_000));

    expect(mocks.getContestEntryStanding).toHaveBeenCalledTimes(1);
  });

  it('reads a live entry\'s standing again when the API says to, counted from its answer, and the contest once it has settled', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderEntry({ contest: contest('ACTIVE'), standing: bracketStandingFixture() });
    await screen.findByTestId('entry-result-place');
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(mocks.getContestEntryStanding).toHaveBeenCalledTimes(1);

    mocks.getContestEntryStanding.mockResolvedValue({ data: bracketStandingFixture({ position: 3, checkAgainAt: null }) });
    await act(() => vi.advanceTimersByTimeAsync(11_000));

    await waitFor(() => expect(screen.getByTestId('entry-result-place')).toHaveTextContent('3rd'));
    expect(mocks.getContest).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    expect(mocks.getContestEntryStanding).toHaveBeenCalledTimes(2);
  });
});
