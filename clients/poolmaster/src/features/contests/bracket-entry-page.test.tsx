import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { DataMemoryRouter } from '@/test/data-memory-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setDeviceWidth } from '@/test/device-color-scheme';
import { getShownToasts } from '@/lib/toast-store';
import { bindApiMocks } from '@/test/msw-api';
import { ContestEntryPage } from './contest-entry-page';
import {
  TEAMS,
  bracketContestFixture,
  bracketEntryFixture,
  bracketGame,
  bracketLeagueContextFixture,
  emptyBracketGames,
  filledBracketGames,
  gamePick,
  gamePicksFixture,
  inRegion,
  secondChanceBracketGames,
} from './test/bracket-fixtures';
import { tournamentBracket } from './test/bracket-tournament-fixture';
import { neutralSides } from './test/game-pick-sides';

const {
  getContestMock,
  getEventMock,
  getGamePicksMock,
  getLeagueMock,
  getSelectionStateMock,
  getContestEntryMock,
  mockLogger,
  saveGamePicksMock,
  submitGamePicksMock,
  updateContestEntryMock,
} = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockImplementation(() => logger);
  return {
    getContestMock: vi.fn(),
    getEventMock: vi.fn(),
    getGamePicksMock: vi.fn(),
    getLeagueMock: vi.fn(),
    getSelectionStateMock: vi.fn(),
    getContestEntryMock: vi.fn(),
    mockLogger: logger,
    saveGamePicksMock: vi.fn(),
    submitGamePicksMock: vi.fn(),
    updateContestEntryMock: vi.fn(),
  };
});

bindApiMocks({
  getContest: getContestMock,
  getEvent: getEventMock,
  getGamePicks: getGamePicksMock,
  getLeague: getLeagueMock,
  getSelectionState: getSelectionStateMock,
  getContestEntry: getContestEntryMock,
  saveGamePicks: saveGamePicksMock,
  submitGamePicks: submitGamePicksMock,
  updateContestEntry: updateContestEntryMock,
});

// The league-context hook reads the cached session user; the page renders bare here.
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

/** A second-chance bracket's lock: the Elite Eight's, as the API gives it on the contest (#3079). */
const ELITE_EIGHT_LOCK = '2099-03-28T21:55:00.000Z';

function renderBracketEntry(entryId = 'entry-1') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <DataMemoryRouter initialEntries={[`/league/BIGDAWGS/contests/contest-1/entries/${entryId}`]}>
        <Routes>
          <Route element={<ContestEntryPage />} path="/league/:leagueCode/contests/:contestId/entries/:entryId" />
          <Route element={<div data-testid="contest-page" />} path="/league/:leagueCode/contests/:contestId" />
        </Routes>
      </DataMemoryRouter>
    </QueryClientProvider>,
  );
}

function primeMocks({ contest = bracketContestFixture(), gamePicks = gamePicksFixture() } = {}) {
  getContestMock.mockResolvedValue({ data: { contest } });
  getGamePicksMock.mockResolvedValue({ data: gamePicks });
  getContestEntryMock.mockImplementation(({ path }: { path: { entryId: string } }) => Promise.resolve({ data: bracketEntryFixture(path.entryId) }));
  getLeagueMock.mockResolvedValue({ data: bracketLeagueContextFixture() });
  getEventMock.mockResolvedValue({ data: { event: { id: 'event-1', sport: 'BASKETBALL', sportLeagueId: 'sport-league-1', startDate: '2099-03-19T16:00:00.000Z' } } });
}

const team = (roundNumber: number, matchNumber: number, sportEventParticipantId: string) =>
  screen.getByTestId(`bracket-game-${roundNumber}-${matchNumber}-team-${sportEventParticipantId}`);

describe('Bracket contest entry page', () => {
  afterEach(() => {
    for (const mock of [
      getContestMock, getEventMock, getGamePicksMock, getLeagueMock, getSelectionStateMock,
      getContestEntryMock, saveGamePicksMock, submitGamePicksMock, updateContestEntryMock,
    ]) {
      mock.mockReset();
    }
  });

  it('ends the screen with one Name and submit section holding the name, the final\'s tiebreaker and Submit bracket, after the picks, and says when to submit by under the name', async () => {
    primeMocks();
    renderBracketEntry();

    const card = await screen.findByTestId('bracket-finish-section');
    expect(within(card).getByRole('heading', { name: 'Name and submit' })).toBeInTheDocument();
    expect(within(card).getByTestId('bracket-finish-entryName')).toHaveValue('Derek’s Bracket');
    expect(within(card).getByLabelText(/^Tiebreaker · total points in the final/)).toBe(screen.getByTestId('bracket-finish-tiebreakerValue'));
    expect(within(card).getByTestId('bracket-finish-save')).toHaveTextContent('Submit bracket');
    expect(screen.getByTestId('bracket-picks').compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('bracket-entry-page-header-meta')).toHaveTextContent('Not submitted · submit by 3/19/2099, 3:55 PM UTC');
    expect(screen.getByTestId('bracket-progress')).toHaveTextContent('Picked0 of 7Points0 ptsMax0 pts');
  });

  it('sends a changed name in the submit itself, in one request', async () => {
    const filled = filledBracketGames();
    primeMocks({ gamePicks: gamePicksFixture({ games: filled, tiebreakerValue: 141, submitRefusal: null }) });
    submitGamePicksMock.mockResolvedValue({ data: gamePicksFixture({ games: filled, tiebreakerValue: 141, status: 'SUBMITTED' }) });
    renderBracketEntry();

    fireEvent.change(await screen.findByTestId('bracket-finish-entryName'), { target: { value: 'Chalk Talk' } });
    fireEvent.click(screen.getByTestId('bracket-finish-save'));

    await waitFor(() => expect(submitGamePicksMock).toHaveBeenCalledTimes(1));
    expect(submitGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({ body: { entryName: 'Chalk Talk' } }));
    expect(updateContestEntryMock).not.toHaveBeenCalled();
    expect(saveGamePicksMock).not.toHaveBeenCalled();
  });

  it('sends no name with a tapped pick, though a new one is typed and not saved yet', async () => {
    primeMocks({ gamePicks: gamePicksFixture({ games: filledBracketGames() }) });
    renderBracketEntry();

    fireEvent.change(await screen.findByTestId('bracket-finish-entryName'), { target: { value: 'Chalk Talk' } });
    fireEvent.click(team(1, 1, TEAMS.vermont.sportEventParticipantId));

    await waitFor(() => expect(saveGamePicksMock).toHaveBeenCalledTimes(1));
    expect(saveGamePicksMock.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ body: { picks: [expect.objectContaining({ holder: { kind: 'TEAM', sportEventParticipantId: TEAMS.vermont.sportEventParticipantId } })] } }));
  });

  it('draws the whole bracket on a desktop: the first region on the left, the second mirrored on the right and the final where they meet, each round named over its column, and never reads the roster selection room', async () => {
    setDeviceWidth(1280);
    primeMocks();
    renderBracketEntry();

    const board = await screen.findByTestId('bracket-board');
    expect(board).toHaveAttribute('data-layout', 'desktop');
    const east = screen.getByTestId('bracket-region-East');
    expect(within(east).getByTestId('bracket-game-1-1')).toBeInTheDocument();
    expect(within(east).getByTestId('bracket-round-2')).toHaveTextContent('Final Four');
    expect(within(east).getByTestId('bracket-round-1')).toHaveTextContent('Elite Eight');
    expect(within(screen.getByTestId('bracket-region-West')).getByTestId('bracket-game-1-3')).toBeInTheDocument();
    expect(within(screen.getByTestId('bracket-middle')).getByTestId('bracket-game-3-1')).toBeInTheDocument();
    expect(east.compareDocumentPosition(screen.getByTestId('bracket-middle')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(getSelectionStateMock).not.toHaveBeenCalled();
  });

  it('offers each first-round game\'s two teams and shows a later side waiting on the earlier round\'s winner until the entry picks it', async () => {
    setDeviceWidth(1280);
    primeMocks();
    renderBracketEntry();

    await screen.findByTestId('bracket-board');
    expect(team(1, 1, TEAMS.duke.sportEventParticipantId)).toHaveTextContent('Duke');
    expect(team(1, 1, TEAMS.vermont.sportEventParticipantId)).toHaveTextContent('Vermont');
    expect(screen.getByTestId('bracket-game-2-1-open-home')).toHaveTextContent('Elite Eight winner');
    expect(screen.getByTestId('bracket-game-3-1-open-away')).toHaveTextContent('Final Four winner');
    expect(screen.getByTestId('bracket-picked-count')).toHaveTextContent('0 of 7');
  });

  it('saves a pick through saveGamePicks and shows the bracket the server answers with, so a later pick the change cleared is shown cleared', async () => {
    // The entry had Duke through round 1's game 1 and round 2's game 1; switching the first to Vermont clears the second.
    const [g1, g2, ...rest] = filledBracketGames();
    primeMocks({ gamePicks: gamePicksFixture({ games: [g1, g2, ...rest] }) });
    const afterSwitch = emptyBracketGames().map((game) => {
      if ((game.roundNumber === 1 && game.matchNumber === 1)) {
        return { ...game, pick: gamePick(TEAMS.vermont) };
      }
      if ((game.roundNumber === 1 && game.matchNumber === 2)) {
        return { ...game, pick: gamePick(TEAMS.houston) };
      }
      if ((game.roundNumber === 2 && game.matchNumber === 1)) {
        return bracketGame({ matchNumber: 1, roundNumber: 2, ...inRegion('East'), sides: neutralSides(null, null, { predictedOne: TEAMS.vermont, predictedTwo: TEAMS.houston }) });
      }
      return game;
    });
    saveGamePicksMock.mockResolvedValue({ data: gamePicksFixture({ games: afterSwitch }) });
    renderBracketEntry();

    await screen.findByTestId('bracket-board');
    expect(team(2, 1, TEAMS.duke.sportEventParticipantId)).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(team(1, 1, TEAMS.vermont.sportEventParticipantId));

    await waitFor(() => expect(saveGamePicksMock).toHaveBeenCalledTimes(1));
    expect(saveGamePicksMock.mock.calls[0]?.[0]).toMatchObject({
      path: { contestId: 'contest-1', entryId: 'entry-1', contestSeasonSlotId: 'contest-slot-event-1' },
      body: { picks: [{ sportEventRoundMatchId: 'match-1-1', holder: { kind: 'TEAM', sportEventParticipantId: TEAMS.vermont.sportEventParticipantId } }] },
    });
    await waitFor(() => expect(team(1, 1, TEAMS.vermont.sportEventParticipantId)).toHaveAttribute('aria-checked', 'true'));
    expect(team(2, 1, TEAMS.vermont.sportEventParticipantId)).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByTestId(`bracket-game-2-1-team-${TEAMS.duke.sportEventParticipantId}`)).not.toBeInTheDocument();
    expect(screen.getByTestId('bracket-picked-count')).toHaveTextContent('2 of 7');
  });

  it('says Saved beside the bracket after a pick is saved, with no toast', async () => {
    primeMocks();
    saveGamePicksMock.mockResolvedValue({ data: { ...gamePicksFixture(), returnedToDraft: false } });
    renderBracketEntry();

    await screen.findByTestId('bracket-board');
    expect(screen.getByTestId('bracket-picks-saved')).toHaveTextContent('');
    fireEvent.click(team(1, 1, TEAMS.duke.sportEventParticipantId));

    await waitFor(() => expect(screen.getByTestId('bracket-picks-saved')).toHaveTextContent('Saved'));
    expect(getShownToasts()).toHaveLength(0);
  });

  it('shows a toast that the entry is a draft again when the API says a pick sent the submitted bracket back to draft', async () => {
    primeMocks({ gamePicks: gamePicksFixture({ games: filledBracketGames(), status: 'SUBMITTED' }) });
    saveGamePicksMock.mockResolvedValue({ data: { ...gamePicksFixture({ status: 'DRAFT' }), returnedToDraft: true } });
    renderBracketEntry();

    await screen.findByTestId('bracket-board');
    fireEvent.click(team(1, 1, TEAMS.vermont.sportEventParticipantId));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(['Your entry is a draft again']));
  });

  it('words a refused pick for the bracket: a team that can no longer reach the game reads as the bracket\'s own sentence', async () => {
    primeMocks();
    saveGamePicksMock.mockResolvedValue({
      error: { error: { code: 'PREDICTION_TEAM_NOT_IN_GAME', kind: 'VALIDATION', message: 'Team is not in the game.' } },
      status: 409,
    });
    renderBracketEntry();

    await screen.findByTestId('bracket-board');
    fireEvent.click(team(1, 1, TEAMS.duke.sportEventParticipantId));

    await waitFor(() => expect(getShownToasts()).toEqual([
      expect.objectContaining({
        title: 'Duke',
        description: 'That team can’t reach this game in your bracket any more. Your bracket has been refreshed.',
      }),
    ]));
  });

  it('shows the server\'s reason and reads the bracket again when a pick is refused', async () => {
    primeMocks();
    saveGamePicksMock.mockResolvedValue({
      error: { error: { code: 'PREDICTION_GAME_STARTED', kind: 'CONFLICT', message: 'Game 1 has started.' } },
      status: 409,
    });
    renderBracketEntry();

    await screen.findByTestId('bracket-board');
    fireEvent.click(team(1, 1, TEAMS.duke.sportEventParticipantId));

    // The refusal names the team pressed, in the app-level message.
    await waitFor(() => expect(getShownToasts()).toEqual([
      expect.objectContaining({ title: 'Duke', description: 'That game has started, so its pick is locked.' }),
    ]));
    expect(screen.getByTestId('bracket-picks-saved')).toHaveTextContent('');
    await waitFor(() => expect(getGamePicksMock).toHaveBeenCalledTimes(2));
  });

  it.each([
    ['unpicked games', undefined, 'Make every pick before you submit.'],
    ['picks that have closed', 'PICKS_CLOSED', 'These picks can’t be submitted any more.'],
  ] as const)('holds Submit bracket for %s and says the API\'s own reason beside it', async (_, submitRefusal, words) => {
    primeMocks(submitRefusal === undefined ? {} : { gamePicks: gamePicksFixture({ games: filledBracketGames(), tiebreakerValue: 141, submitRefusal }) });
    renderBracketEntry();

    expect(await screen.findByTestId('bracket-finish-save')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('bracket-finish-section')).toHaveTextContent(words);
  });

  it('sends a typed tiebreaker and name in the one submit, and returns to the contest\'s page', async () => {
    const filled = filledBracketGames();
    primeMocks({ gamePicks: gamePicksFixture({ games: filled, submitRefusal: null }) });
    submitGamePicksMock.mockResolvedValue({
      data: gamePicksFixture({ games: filled, tiebreakerValue: 141, status: 'SUBMITTED' }),
    });
    renderBracketEntry();

    fireEvent.change(await screen.findByTestId('bracket-finish-entryName'), { target: { value: 'Chalk Talk' } });
    fireEvent.change(screen.getByTestId('bracket-finish-tiebreakerValue'), { target: { value: '141' } });
    fireEvent.click(screen.getByTestId('bracket-finish-save'));

    expect(await screen.findByTestId('contest-page')).toBeInTheDocument();
    expect(submitGamePicksMock).toHaveBeenCalledTimes(1);
    expect(submitGamePicksMock.mock.calls[0]?.[0]).toMatchObject({
      path: { contestId: 'contest-1', entryId: 'entry-1', contestSeasonSlotId: 'contest-slot-event-1' },
      body: { entryName: 'Chalk Talk', tiebreakerValue: 141 },
    });
    expect(saveGamePicksMock).not.toHaveBeenCalled();
    expect(updateContestEntryMock).not.toHaveBeenCalled();
  });

  it('shows a refused submit once, keeps the typed name and tiebreaker, and stays on the bracket', async () => {
    primeMocks({ gamePicks: gamePicksFixture({ games: filledBracketGames(), submitRefusal: null }) });
    submitGamePicksMock.mockResolvedValue({ error: { error: { code: 'CONTEST_ENTRY_NAME_DUPLICATE', kind: 'CONFLICT', message: 'Taken.' } }, status: 409 });
    renderBracketEntry();

    fireEvent.change(await screen.findByTestId('bracket-finish-entryName'), { target: { value: 'Chalk Talk' } });
    fireEvent.change(screen.getByTestId('bracket-finish-tiebreakerValue'), { target: { value: '141' } });
    fireEvent.click(screen.getByTestId('bracket-finish-save'));

    await waitFor(() => expect(submitGamePicksMock).toHaveBeenCalledTimes(1));
    // The API says this refusal is about no one field, so the form says it once, at its top.
    await waitFor(() => expect(screen.getByTestId('bracket-finish-message')).not.toBeEmptyDOMElement());
    expect(screen.getAllByText(screen.getByTestId('bracket-finish-message').textContent)).toHaveLength(1);
    expect(screen.getByTestId('bracket-finish-entryName')).toHaveValue('Chalk Talk');
    expect(screen.getByTestId('bracket-finish-tiebreakerValue')).toHaveValue('141');
    expect(screen.queryByTestId('contest-page')).not.toBeInTheDocument();
  });

  it('keeps Submit bracket off while a pick is still being saved, and takes no press on a pick while the submit is running', async () => {
    const filled = filledBracketGames();
    const complete = gamePicksFixture({ games: filled, tiebreakerValue: 141, submitRefusal: null });
    primeMocks({ gamePicks: complete });
    let answerTheSave: () => void = () => undefined;
    saveGamePicksMock.mockReturnValue(new Promise((resolve) => {
      answerTheSave = () => resolve({ data: { ...complete, returnedToDraft: false } });
    }));
    let answerTheSubmit: () => void = () => undefined;
    submitGamePicksMock.mockReturnValue(new Promise((resolve) => {
      answerTheSubmit = () => resolve({ data: gamePicksFixture({ games: filled, tiebreakerValue: 141, status: 'SUBMITTED' }) });
    }));
    renderBracketEntry();

    await waitFor(() => expect(screen.getByTestId('bracket-finish-save')).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(team(1, 1, TEAMS.vermont.sportEventParticipantId));
    await waitFor(() => expect(saveGamePicksMock).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('bracket-finish-save')).toHaveAttribute('aria-disabled', 'true');

    answerTheSave();
    await waitFor(() => expect(screen.getByTestId('bracket-finish-save')).not.toHaveAttribute('aria-disabled'));

    // A pick pressed while the submit is on its way could pass it.
    fireEvent.click(screen.getByTestId('bracket-finish-save'));
    await waitFor(() => expect(submitGamePicksMock).toHaveBeenCalledTimes(1));
    expect(team(1, 1, TEAMS.vermont.sportEventParticipantId)).toHaveAttribute('aria-disabled', 'true');

    answerTheSubmit();
    expect(await screen.findByTestId('contest-page')).toBeInTheDocument();
  });

  it.each([
    ['PREDICTION_WEEK_INCOMPLETE', 'Make every pick before you submit.'],
    ['CONTEST_TIEBREAKER_MISSING', 'Enter a tiebreaker before you submit.'],
  ])('explains a submit refused with 409 %s in plain words', async (code, message) => {
    const filled = filledBracketGames();
    primeMocks({ gamePicks: gamePicksFixture({ games: filled, tiebreakerValue: 141, submitRefusal: null }) });
    submitGamePicksMock.mockResolvedValue({ error: { error: { code, kind: 'CONFLICT', message: 'Refused.' } }, status: 409 });
    renderBracketEntry();

    fireEvent.click(await screen.findByTestId('bracket-finish-save'));

    await waitFor(() => expect(screen.getByTestId('bracket-finish-message')).toHaveTextContent(message));
  });

  // #704: a tennis draw's bracket reads players, matches and sets, never teams, games or points.
  it('words a tennis bracket in its sport\'s own nouns: players and matches to pick, and the final\'s total sets as the tiebreaker', async () => {
    primeMocks({ contest: bracketContestFixture({ sport: 'TENNIS' }) });
    renderBracketEntry();

    await screen.findByTestId('bracket-finish-save');
    fireEvent.click(screen.getByTestId('contest-entry-builder-heading-help'));
    expect(screen.getByTestId('contest-entry-builder-heading-help-callout')).toHaveTextContent(/^Pick the winner of each match\. A later match offers the players you picked/);
    expect(screen.getByLabelText(/^Tiebreaker · total sets in the final/)).toBeInTheDocument();
    expect(screen.getByTestId('bracket-finish-section')).toHaveTextContent('Make every pick before you submit.');
    expect(screen.getByTestId('bracket-finish-section')).not.toHaveTextContent(/\bgames?\b/);
  });

  it('asks for the last game\'s total when the final is a best-of series, the score the board measures the guess against', async () => {
    primeMocks({ gamePicks: gamePicksFixture({ tiebreakerSeriesFormat: 'BEST_OF' }) });
    renderBracketEntry();

    expect(await screen.findByLabelText('Tiebreaker · total points in the last game of the final')).toBe(screen.getByTestId('bracket-finish-tiebreakerValue'));
  });

  it('says at the field that a tiebreaker above the highest guess the API gave is too big, and submits nothing', async () => {
    primeMocks({ gamePicks: gamePicksFixture({ games: filledBracketGames(), submitRefusal: null, tiebreaker: { kind: 'GAME_TOTAL_POINTS', min: 0, max: 250 } }) });
    renderBracketEntry();

    fireEvent.change(await screen.findByTestId('bracket-finish-tiebreakerValue'), { target: { value: '251' } });
    fireEvent.click(screen.getByTestId('bracket-finish-save'));

    expect(await screen.findByText('Tiebreaker · total points in the final must be at most 250.')).toBeInTheDocument();
    expect(submitGamePicksMock).not.toHaveBeenCalled();
    expect(saveGamePicksMock).not.toHaveBeenCalled();
  });

  it('shows a started bracket read-only, each line marked by the pick that put its team there: right, wrong, or not played yet, with the tiebreaker under the middle', async () => {
    setDeviceWidth(1280);
    const started = filledBracketGames().map((game) => ({ ...game, locked: true, canPick: false, revealed: true }));
    const marked = started.map((game) => {
      if ((game.roundNumber === 1 && game.matchNumber === 1)) {
        return { ...game, status: 'COMPLETED' as const, pick: gamePick(TEAMS.duke, { outcome: 'CORRECT', points: 1 }) };
      }
      if ((game.roundNumber === 1 && game.matchNumber === 2)) {
        return { ...game, status: 'COMPLETED' as const, pick: gamePick(TEAMS.houston, { outcome: 'BUSTED', points: 0 }) };
      }
      if ((game.roundNumber === 2 && game.matchNumber === 1)) {
        return { ...game, sides: neutralSides(TEAMS.duke, TEAMS.texas, { predictedOne: TEAMS.duke, predictedTwo: TEAMS.houston }) };
      }
      return game;
    });
    primeMocks({
      contest: bracketContestFixture({ status: 'ACTIVE' }),
      gamePicks: gamePicksFixture({ games: marked, canEdit: false, bracket: { currentRoundNumber: 1, champion: { team: TEAMS.duke, fedSeat: null, isOut: false } }, status: 'SUBMITTED', tiebreakerValue: 141, points: 1, maxPossiblePoints: 9 }),
    });
    renderBracketEntry();

    await screen.findByTestId('bracket-board');
    expect(team(2, 1, TEAMS.duke.sportEventParticipantId)).toHaveAttribute('data-mark', 'right');
    const houston = team(2, 1, TEAMS.houston.sportEventParticipantId);
    expect(houston).toHaveAttribute('data-mark', 'wrong');
    expect(houston).toHaveTextContent('Texas');
    expect(team(3, 1, TEAMS.duke.sportEventParticipantId)).toHaveAttribute('data-mark', 'none');
    expect(screen.queryByRole('button', { name: /Duke/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('bracket-champion-name')).toHaveTextContent('Duke');
    expect(screen.getByTestId('bracket-points')).toHaveTextContent('1 pt');
    expect(screen.getByTestId('bracket-max-possible')).toHaveTextContent('9 pts');
    expect(screen.queryByTestId('bracket-submit-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('bracket-view-tiebreaker')).toHaveTextContent('Tiebreaker: 141 total points in the final.');
  });

  it('offers no pick once the API says the picks can no longer change, whatever a game on its own would take', async () => {
    primeMocks({ gamePicks: gamePicksFixture({ games: filledBracketGames(), canEdit: false }) });
    renderBracketEntry();

    await screen.findByTestId('bracket-board');
    fireEvent.click(screen.getByTestId('contest-entry-status'));
    expect(screen.getByTestId('contest-entry-status-card-subtitle')).not.toHaveTextContent('Open until');
    expect(screen.getByTestId('bracket-entry-page-header-meta')).not.toHaveTextContent('submit by');
    expect(screen.getByTestId('contest-entry-builder-heading')).not.toHaveTextContent('Fill in');
    expect(screen.queryByRole('radio', { name: /Duke/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('bracket-picks-saved')).not.toBeInTheDocument();
  });

  it('opens on a phone at the round the answer says the bracket is on', async () => {
    const { games, ...bracket } = tournamentBracket({ playedRounds: 1 });
    primeMocks({ contest: bracketContestFixture({ status: 'ACTIVE' }), gamePicks: gamePicksFixture({ games, bracket, status: 'SUBMITTED' }) });
    renderBracketEntry();

    await screen.findByTestId('bracket-board');
    expect(screen.getAllByTestId('bracket-round-nav-shown').map((round) => round.textContent)).toEqual(['Round of 32', 'Sweet 16']);
  });
});

describe('Bracket contest entry page › a second-chance bracket', () => {
  afterEach(() => {
    for (const mock of [
      getContestMock, getEventMock, getGamePicksMock, getLeagueMock, getSelectionStateMock,
      getContestEntryMock, saveGamePicksMock, submitGamePicksMock, updateContestEntryMock,
    ]) {
      mock.mockReset();
    }
  });

  it('draws a bracket starting at the Elite Eight from that round, by region, with each round named for where it falls in the six', async () => {
    setDeviceWidth(1280);
    primeMocks({ gamePicks: gamePicksFixture({ games: secondChanceBracketGames() }) });
    renderBracketEntry();

    await screen.findByTestId('bracket-board');
    const east = screen.getByTestId('bracket-region-East');
    expect(within(east).getByTestId('bracket-round-4')).toHaveTextContent('Elite Eight');
    const middle = screen.getByTestId('bracket-middle');
    expect(within(middle).getAllByTestId('bracket-round-5')[0]).toHaveTextContent('Final Four');
    expect(within(middle).getByTestId('bracket-round-6')).toHaveTextContent('National Championship');
    expect(screen.queryByTestId('bracket-round-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('bracket-picked-count')).toHaveTextContent('0 of 7');
  });

  it('offers the starting round\'s decided teams as choices, and has a later side wait on that round\'s winner', async () => {
    setDeviceWidth(1280);
    primeMocks({ gamePicks: gamePicksFixture({ games: secondChanceBracketGames() }) });
    renderBracketEntry();

    await screen.findByTestId('bracket-board');
    expect(team(4, 1, TEAMS.duke.sportEventParticipantId)).toHaveRole('radio');
    expect(team(4, 1, TEAMS.vermont.sportEventParticipantId)).toHaveRole('radio');
    expect(screen.getByTestId('bracket-game-5-1-open-home')).toHaveTextContent('Elite Eight winner');
    expect(screen.getByTestId('bracket-game-6-1-open-home')).toHaveTextContent('Final Four winner');
  });

  it('says the bracket is open, and its picks lock, until the lock the API gives the contest on the round it starts in, never a time of its own', async () => {
    primeMocks({ contest: bracketContestFixture({ locksAt: ELITE_EIGHT_LOCK }), gamePicks: gamePicksFixture({ games: secondChanceBracketGames() }) });
    renderBracketEntry();

    await screen.findByTestId('bracket-board');
    fireEvent.click(screen.getByTestId('contest-entry-status'));
    expect(screen.getByTestId('contest-entry-status-card-subtitle')).toHaveTextContent('Open until 3/28/2099, 9:55 PM UTC');
    expect(screen.getByTestId('bracket-entry-page-header-meta')).toHaveTextContent('Not submitted · submit by 3/28/2099, 9:55 PM UTC');
    expect(screen.queryByText(/3\/19\/2099/)).not.toBeInTheDocument();
  });
});
