import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { DataMemoryRouter } from '@/test/data-memory-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getContestQueryKey, getGamePicksQueryKey } from '@/lib/api';
import { getShownToasts } from '@/lib/toast-store';
import { bindApiMocks } from '@/test/msw-api';
import { ContestEntryPage } from './contest-entry-page';
import { pickEmBoardGames } from './pick-em-board';
import { bracketLeagueContextFixture } from './test/bracket-fixtures';
import {
  NFL_TEAMS,
  pickEmContestFixture,
  pickEmEntryFixture,
  pickEmWeekFixture,
  playoffSurvivorContestFixture,
  playoffSurvivorFixture,
  survivorWeekFixture,
  week1Games,
  weekPick,
} from './test/pick-em-fixtures';
import { awayAtHomeSides, neutralSides } from './test/game-pick-sides';
import { z } from 'zod';

const {
  getContestMock,
  getGamePicksMock,
  getLeagueMock,
  getSelectionStateMock,
  getContestEntryMock,
  mockLogger,
  saveGamePicksMock,
  submitGamePicksMock,
  listEventRoundsMock,
} = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockImplementation(() => logger);
  return {
    getContestMock: vi.fn(),
    getGamePicksMock: vi.fn(),
    getLeagueMock: vi.fn(),
    getSelectionStateMock: vi.fn(),
    getContestEntryMock: vi.fn(),
    mockLogger: logger,
    saveGamePicksMock: vi.fn(),
    submitGamePicksMock: vi.fn(),
    listEventRoundsMock: vi.fn(),
  };
});

bindApiMocks({
  getContest: getContestMock,
  getGamePicks: getGamePicksMock,
  getLeague: getLeagueMock,
  getSelectionState: getSelectionStateMock,
  getContestEntry: getContestEntryMock,
  saveGamePicks: saveGamePicksMock,
  submitGamePicks: submitGamePicksMock,
  listEventRounds: listEventRoundsMock,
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

function renderPickEmEntry(entryId = 'entry-1') {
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
  return { queryClient };
}

function primeMocks({ week = pickEmWeekFixture() } = {}) {
  getContestMock.mockResolvedValue({ data: { contest: pickEmContestFixture() } });
  getGamePicksMock.mockResolvedValue({ data: week });
  getContestEntryMock.mockImplementation(({ path }: { path: { entryId: string } }) => Promise.resolve({ data: pickEmEntryFixture(path.entryId) }));
  getLeagueMock.mockResolvedValue({ data: bracketLeagueContextFixture() });
}

function savedBody(call = 0) {
  return z.object({ body: z.record(z.string(), z.unknown()) }).parse(saveGamePicksMock.mock.calls[call]?.[0]).body;
}

const team = (roundNumber: number, matchNumber: number, sportEventParticipantId: string) =>
  screen.getByTestId(`pick-em-game-${roundNumber}-${matchNumber}-team-${sportEventParticipantId}`);

describe('Pick\'em contest entry page', () => {
  afterEach(() => {
    for (const mock of [
      getContestMock, getGamePicksMock, getLeagueMock, getSelectionStateMock,
      getContestEntryMock, saveGamePicksMock, submitGamePicksMock,
    ]) {
      mock.mockReset();
    }
  });

  it('ends the week with one Name and submit section holding the name, the tiebreaker naming its game, and Submit week, after the games', async () => {
    primeMocks();
    renderPickEmEntry();

    const card = await screen.findByTestId('pick-em-finish-section');
    expect(within(card).getByRole('heading', { name: 'Name and submit' })).toBeInTheDocument();
    expect(within(card).getByTestId('pick-em-finish-entryName')).toBeInTheDocument();
    expect(within(card).getByLabelText(/^Tiebreaker · total points, Bears at Packers/)).toBe(screen.getByTestId('pick-em-finish-tiebreakerValue'));
    expect(within(card).getByTestId('pick-em-finish-save')).toHaveTextContent('Submit week');
    expect(screen.getByTestId('pick-em-picks').compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(screen.getByTestId('pick-em-games')).queryByTestId('pick-em-finish-tiebreakerValue')).not.toBeInTheDocument();
  });

  it('keeps how to pick behind the section title\'s (?), with a link to How to Play, and no sentence above the games', async () => {
    primeMocks();
    renderPickEmEntry();

    fireEvent.click(await screen.findByTestId('contest-entry-builder-heading-help'));

    expect(screen.getByTestId('contest-entry-builder-heading-help-callout')).toHaveTextContent('Tap the team you think wins each game. Each correct pick scores 1 point.');
    expect(screen.getByTestId('contest-entry-builder-heading-help-link')).toHaveAttribute('href', expect.stringContaining('format=PICK_EM'));
    expect(within(screen.getByTestId('pick-em-picks-body')).queryByText(/Tap the team/)).not.toBeInTheDocument();
  });

  it('tells a confidence pool how to rank its picks behind the (?), not the straight pool\'s help', async () => {
    primeMocks({ week: pickEmWeekFixture({ mode: 'CONFIDENCE' }) });
    renderPickEmEntry();

    fireEvent.click(await screen.findByTestId('contest-entry-builder-heading-help'));

    expect(screen.getByTestId('contest-entry-builder-heading-help-callout')).toHaveTextContent('Tap the team you think wins each game, then rank your picks from 3, the one you\'re surest of, down to 1.');
  });

  it('takes no press on a pick while a submitted week\'s Save of its name is on its way', async () => {
    const picked = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers) },
      2: { pick: weekPick(NFL_TEAMS.chiefs) },
      3: { pick: weekPick(NFL_TEAMS.eagles) },
    });
    const submitted = pickEmWeekFixture({ games: picked, tiebreakerValue: 44, status: 'SUBMITTED' });
    primeMocks({ week: submitted });
    let answerTheSave: () => void = () => undefined;
    saveGamePicksMock.mockReturnValue(new Promise((resolve) => {
      answerTheSave = () => resolve({ data: { ...submitted, entryName: 'Sunday Charge', returnedToDraft: false } });
    }));
    renderPickEmEntry();

    fireEvent.change(await screen.findByTestId('pick-em-finish-entryName'), { target: { value: 'Sunday Charge' } });
    fireEvent.click(screen.getByTestId('pick-em-finish-save'));

    await waitFor(() => expect(saveGamePicksMock).toHaveBeenCalledTimes(1));
    expect(team(1, 2, NFL_TEAMS.bills.sportEventParticipantId)).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(team(1, 2, NFL_TEAMS.bills.sportEventParticipantId));
    expect(saveGamePicksMock).toHaveBeenCalledTimes(1);

    answerTheSave();
    await waitFor(() => expect(team(1, 2, NFL_TEAMS.bills.sportEventParticipantId)).not.toHaveAttribute('aria-disabled'));
  });

  it('leaves a week no event plays out of the week picker', async () => {
    primeMocks();
    const contest = pickEmContestFixture();
    const [first] = contest.coveredSlots;
    const unplayed = { ...first, contestSeasonSlotId: 'contest-slot-week-3', entrySlotId: 'contest-slot-week-3', seasonSlotId: 'slot-week-3', sportEventId: null };
    getContestMock.mockResolvedValue({ data: { contest: { ...contest, coveredSlots: [...contest.coveredSlots, unplayed] } } });
    renderPickEmEntry();

    const switcher = await screen.findByTestId('pick-em-week-switcher');
    expect(within(switcher).getAllByRole('option').map((option) => option.getAttribute('value'))).toEqual(['contest-slot-week-1', 'contest-slot-week-2']);
  });

  it('opens on the week being picked, lists its games in the order the API sends them, never re-sorted by kickoff, with the away team first, and never reads the roster selection room', async () => {
    primeMocks();
    renderPickEmEntry();

    await screen.findByTestId('pick-em-games');
    expect(getGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { contestId: 'contest-1', entryId: 'entry-1', contestSeasonSlotId: 'contest-slot-week-1' },
    }));
    const games = within(screen.getByTestId('pick-em-games')).getAllByRole('listitem').map((item) => item.getAttribute('data-testid'));
    expect(games).toEqual(['pick-em-game-1-1', 'pick-em-game-1-2', 'pick-em-game-1-3']);
    const sunday = within(screen.getByTestId('pick-em-game-1-2')).getAllByRole('radio').map((button) => button.textContent);
    expect(sunday).toEqual(['Bills', 'Chiefs']);
    expect(screen.getByTestId('pick-em-progress')).toHaveTextContent('Picked0 of 3Points0 ptsMax3 pts');
    expect(getSelectionStateMock).not.toHaveBeenCalled();
  });

  it('shows on each game still open when its pick locks, the lock the API sends rather than its kickoff, and no lock time on a game already locked', async () => {
    primeMocks({ week: pickEmWeekFixture({ games: week1Games({ 1: { locksAt: '2099-09-15T00:10:00.000Z' }, 3: { locked: true } }) }) });
    renderPickEmEntry();

    expect(await screen.findByTestId('pick-em-game-1-1-locks')).toHaveTextContent('Locks 9/15/2099, 12:10 AM UTC');
    expect(screen.getByTestId('pick-em-game-1-1-kickoff')).toHaveTextContent('9/15/2099, 12:15 AM UTC');
    expect(screen.queryByTestId('pick-em-game-1-3-locks')).not.toBeInTheDocument();
    expect(screen.getByTestId('pick-em-game-1-3-locked')).toHaveTextContent('Locked');
  });

  it('offers no submit-by time and no lock time on a week whose games have no lock yet, never working one out from a kickoff', async () => {
    getContestMock.mockResolvedValue({ data: { contest: pickEmContestFixture({ coveredSlots: pickEmContestFixture().coveredSlots.map((slot) => ({ ...slot, closesAt: null })) }) } });
    getGamePicksMock.mockResolvedValue({ data: pickEmWeekFixture({ games: week1Games({ 1: { locksAt: null, locked: true }, 2: { locksAt: null, locked: true }, 3: { locksAt: null, locked: true } }), canEdit: false }) });
    getContestEntryMock.mockImplementation(({ path }: { path: { entryId: string } }) => Promise.resolve({ data: pickEmEntryFixture(path.entryId) }));
    getLeagueMock.mockResolvedValue({ data: bracketLeagueContextFixture() });
    renderPickEmEntry();

    await screen.findByTestId('pick-em-games');
    expect(screen.queryByTestId('pick-em-game-1-1-locks')).not.toBeInTheDocument();
    expect(screen.getByTestId('pick-em-entry-page-header-meta')).not.toHaveTextContent(/submit by/);
  });

  it('says under the name that a draft week is not submitted and when to submit by, with no warning notice, and beside a held Submit week the API\'s reason it cannot be submitted yet', async () => {
    primeMocks();
    renderPickEmEntry();

    expect(await screen.findByTestId('pick-em-entry-page-header-meta')).toHaveTextContent(/^Not submitted · submit by /);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('pick-em-finish-section')).toHaveTextContent('Make every pick before you submit.');
    expect(screen.getByTestId('pick-em-finish-save')).toHaveAttribute('aria-disabled', 'true');
  });

  it.each([
    ['the away team "at" the home team', false, 'BUF at KC'],
    ['the two teams "vs" at a neutral site', true, 'BUF vs KC'],
  ])('says who is at home above a game\'s pick buttons: %s, in the contest page\'s line for the game', async (_, isNeutralSite, line) => {
    const week = pickEmWeekFixture({ games: week1Games(isNeutralSite ? { 2: { isNeutralSite, sides: neutralSides(NFL_TEAMS.bills, NFL_TEAMS.chiefs) } } : {}) });
    primeMocks({ week });
    renderPickEmEntry();

    const contestPageLine = pickEmBoardGames(week.games, () => '').find((game) => game.id === 'match-2')?.matchup;
    expect(contestPageLine).toBe(line);
    expect(await screen.findByTestId('pick-em-game-1-2-matchup')).toHaveTextContent(line);
  });

  it('offers only the game\'s two teams to pick, with no tie choice', async () => {
    primeMocks();
    renderPickEmEntry();

    const sunday = within(await screen.findByTestId('pick-em-game-1-2')).getAllByRole('radio').map((button) => button.textContent);
    expect(sunday).toEqual(['Bills', 'Chiefs']);
    expect(screen.queryByTestId('pick-em-game-1-2-tie')).not.toBeInTheDocument();
  });

  it('saves a tapped team as the game\'s pick and shows the week the server answers with', async () => {
    primeMocks();
    saveGamePicksMock.mockResolvedValue({
      data: pickEmWeekFixture({ games: week1Games({ 2: { pick: weekPick(NFL_TEAMS.chiefs) } }) }),
    });
    renderPickEmEntry();

    fireEvent.click(await screen.findByTestId(`pick-em-game-1-2-team-${NFL_TEAMS.chiefs.sportEventParticipantId}`));

    await waitFor(() => expect(saveGamePicksMock).toHaveBeenCalledTimes(1));
    expect(savedBody()).toEqual({ picks: [{ sportEventRoundMatchId: 'match-2', sportEventParticipantId: NFL_TEAMS.chiefs.sportEventParticipantId }] });
    await waitFor(() => expect(team(1, 2, NFL_TEAMS.chiefs.sportEventParticipantId)).toBeChecked());
    expect(screen.getByTestId('pick-em-picked-count')).toHaveTextContent('1 of 3');
  });

  it('says Saved beside the games after a pick is saved, with no toast', async () => {
    primeMocks();
    saveGamePicksMock.mockResolvedValue({
      data: { ...pickEmWeekFixture({ games: week1Games({ 2: { pick: weekPick(NFL_TEAMS.chiefs) } }) }), returnedToDraft: false },
    });
    renderPickEmEntry();

    fireEvent.click(await screen.findByTestId(`pick-em-game-1-2-team-${NFL_TEAMS.chiefs.sportEventParticipantId}`));

    await waitFor(() => expect(screen.getByTestId('pick-em-picks-saved')).toHaveTextContent('Saved'));
    expect(getShownToasts()).toHaveLength(0);
  });

  it('shows a toast that the entry is a draft again when the API says a change sent the submitted week back to draft', async () => {
    const picked = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers) },
      2: { pick: weekPick(NFL_TEAMS.chiefs) },
      3: { pick: weekPick(NFL_TEAMS.eagles) },
    });
    primeMocks({ week: pickEmWeekFixture({ games: picked, tiebreakerValue: 44, status: 'SUBMITTED' }) });
    saveGamePicksMock.mockResolvedValue({ data: { ...pickEmWeekFixture({ games: picked, tiebreakerValue: 44, status: 'DRAFT' }), returnedToDraft: true } });
    renderPickEmEntry();

    fireEvent.click(await screen.findByTestId(`pick-em-game-1-2-team-${NFL_TEAMS.bills.sportEventParticipantId}`));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(['Your entry is a draft again']));
  });

  it('keeps Submit week off while a pick is still being saved, so the submit cannot pass the save on its way', async () => {
    const picked = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers) },
      2: { pick: weekPick(NFL_TEAMS.chiefs) },
      3: { pick: weekPick(NFL_TEAMS.eagles) },
    });
    const complete = pickEmWeekFixture({ games: picked, tiebreakerValue: 44, submitRefusal: null });
    primeMocks({ week: complete });
    let answerTheSave: () => void = () => undefined;
    saveGamePicksMock.mockReturnValue(new Promise((resolve) => {
      answerTheSave = () => resolve({ data: { ...complete, returnedToDraft: false } });
    }));
    renderPickEmEntry();

    await waitFor(() => expect(screen.getByTestId('pick-em-finish-save')).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(team(1, 2, NFL_TEAMS.bills.sportEventParticipantId));

    await waitFor(() => expect(saveGamePicksMock).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('pick-em-finish-save')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByTestId('pick-em-finish-save'));
    expect(submitGamePicksMock).not.toHaveBeenCalled();

    answerTheSave();
    await waitFor(() => expect(screen.getByTestId('pick-em-finish-save')).not.toHaveAttribute('aria-disabled'));
  });

  it('takes no press on a pick while the submit is running, so two answers are never on their way at once', async () => {
    const picked = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers) },
      2: { pick: weekPick(NFL_TEAMS.chiefs) },
      3: { pick: weekPick(NFL_TEAMS.eagles) },
    });
    primeMocks({ week: pickEmWeekFixture({ games: picked, submitRefusal: null }) });
    let answerTheSubmit: () => void = () => undefined;
    submitGamePicksMock.mockReturnValue(new Promise((resolve) => {
      answerTheSubmit = () => resolve({ data: pickEmWeekFixture({ games: picked, tiebreakerValue: 44, status: 'SUBMITTED' }) });
    }));
    renderPickEmEntry();

    fireEvent.change(await screen.findByTestId('pick-em-finish-tiebreakerValue'), { target: { value: '44' } });
    expect(team(1, 2, NFL_TEAMS.bills.sportEventParticipantId)).toBeEnabled();
    fireEvent.click(screen.getByTestId('pick-em-finish-save'));

    await waitFor(() => expect(submitGamePicksMock).toHaveBeenCalledTimes(1));
    expect(team(1, 2, NFL_TEAMS.bills.sportEventParticipantId)).toHaveAttribute('aria-disabled', 'true');
    expect(saveGamePicksMock).not.toHaveBeenCalled();

    answerTheSubmit();
    expect(await screen.findByTestId('contest-page')).toBeInTheDocument();
  });

  it('sends a typed tiebreaker and name in the one submit of the week', async () => {
    const picked = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers) },
      2: { pick: weekPick(NFL_TEAMS.chiefs) },
      3: { pick: weekPick(NFL_TEAMS.eagles) },
    });
    primeMocks({ week: pickEmWeekFixture({ games: picked, submitRefusal: null }) });
    submitGamePicksMock.mockResolvedValue({ data: pickEmWeekFixture({ games: picked, tiebreakerValue: 44, status: 'SUBMITTED' }) });
    renderPickEmEntry();

    expect(within(await screen.findByTestId('pick-em-game-1-1')).getByText('Tiebreaker game')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('pick-em-finish-tiebreakerValue'), { target: { value: '44' } });
    fireEvent.change(screen.getByTestId('pick-em-finish-entryName'), { target: { value: 'Sunday Charge' } });
    fireEvent.click(screen.getByTestId('pick-em-finish-save'));

    expect(await screen.findByTestId('contest-page')).toBeInTheDocument();
    expect(submitGamePicksMock).toHaveBeenCalledTimes(1);
    expect(submitGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({ body: { entryName: 'Sunday Charge', tiebreakerValue: 44 } }));
    expect(saveGamePicksMock).not.toHaveBeenCalled();
    expect(getShownToasts().map((toast) => toast.title)).toEqual(['Picks submitted']);
  });

  it('leaves a name typed before the contest\'s entries closed out of a later submit, so a week still open submits though the name field has gone', async () => {
    const picked = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers) },
      2: { pick: weekPick(NFL_TEAMS.chiefs) },
      3: { pick: weekPick(NFL_TEAMS.eagles) },
    });
    primeMocks({ week: pickEmWeekFixture({ games: picked, submitRefusal: null, tiebreakerValue: 44 }) });
    submitGamePicksMock.mockResolvedValue({ data: pickEmWeekFixture({ games: picked, tiebreakerValue: 44, status: 'SUBMITTED' }) });
    const { queryClient } = renderPickEmEntry();
    fireEvent.change(await screen.findByTestId('pick-em-finish-entryName'), { target: { value: 'Sunday Charge' } });

    getContestMock.mockResolvedValue({ data: { contest: pickEmContestFixture({ entriesOpen: false }) } });
    await queryClient.refetchQueries({ queryKey: getContestQueryKey({ path: { contestId: 'contest-1' } }) });
    await waitFor(() => expect(screen.queryByTestId('pick-em-finish-entryName')).not.toBeInTheDocument());
    fireEvent.click(screen.getByTestId('pick-em-finish-save'));

    expect(await screen.findByTestId('contest-page')).toBeInTheDocument();
    expect(submitGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({ body: {} }));
  });

  it('holds the tiebreaker on the saved guess with the API\'s reason, dropping the guess typed in its box, once the API says the week can no longer change, leaving Save waiting for a change', async () => {
    const week = (canEdit: boolean) => pickEmWeekFixture({
      games: week1Games({
        1: { pick: weekPick(NFL_TEAMS.packers) },
        2: { pick: weekPick(NFL_TEAMS.chiefs) },
        3: { pick: weekPick(NFL_TEAMS.eagles) },
      }),
      canEdit,
      tiebreakerValue: 44,
      status: 'SUBMITTED',
    });
    primeMocks({ week: week(true) });
    const { queryClient } = renderPickEmEntry();
    fireEvent.change(await screen.findByTestId('pick-em-finish-tiebreakerValue'), { target: { value: '51' } });
    expect(screen.getByTestId('pick-em-finish-save')).toBeEnabled();

    getGamePicksMock.mockResolvedValue({ data: week(false) });
    await queryClient.refetchQueries({ queryKey: getGamePicksQueryKey({ path: { contestId: 'contest-1', entryId: 'entry-1', contestSeasonSlotId: 'contest-slot-week-1' } }) });

    await waitFor(() => expect(screen.getByTestId('pick-em-finish-tiebreakerValue')).not.toBeInstanceOf(HTMLInputElement));
    expect(screen.getByTestId('pick-em-finish-tiebreakerValue')).toHaveTextContent('44');
    expect(screen.getByText('These picks are closed, so the tiebreaker can’t change.')).toBeInTheDocument();
    expect(screen.getByTestId('pick-em-finish-save')).toBeDisabled();
    expect(saveGamePicksMock).not.toHaveBeenCalled();
  });

  it.each([
    { typed: 'tiebreaker', name: null, tiebreaker: '51', body: { tiebreakerValue: 51 }, toast: 'Tiebreaker saved' },
    { typed: 'name', name: 'Sunday Charge', tiebreaker: null, body: { entryName: 'Sunday Charge' }, toast: 'Entry name saved' },
    { typed: 'name and tiebreaker', name: 'Sunday Charge', tiebreaker: '51', body: { entryName: 'Sunday Charge', tiebreakerValue: 51 }, toast: 'Saved' },
  ])('saves a changed $typed on a submitted week with Save, in one request that stays on the week', async ({ body, name, tiebreaker, toast }) => {
    const picked = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers) },
      2: { pick: weekPick(NFL_TEAMS.chiefs) },
      3: { pick: weekPick(NFL_TEAMS.eagles) },
    });
    primeMocks({ week: pickEmWeekFixture({ games: picked, tiebreakerValue: 44, status: 'SUBMITTED' }) });
    saveGamePicksMock.mockResolvedValue({ data: pickEmWeekFixture({ games: picked, tiebreakerValue: 51, status: 'SUBMITTED' }) });
    renderPickEmEntry();

    expect(await screen.findByTestId('pick-em-finish-save')).toHaveTextContent('Save');
    expect(screen.getByTestId('pick-em-finish-save')).toBeDisabled();
    if (tiebreaker !== null) fireEvent.change(screen.getByTestId('pick-em-finish-tiebreakerValue'), { target: { value: tiebreaker } });
    if (name !== null) fireEvent.change(screen.getByTestId('pick-em-finish-entryName'), { target: { value: name } });
    fireEvent.click(screen.getByTestId('pick-em-finish-save'));

    await waitFor(() => expect(saveGamePicksMock).toHaveBeenCalledTimes(1));
    expect(savedBody()).toEqual({ picks: [], ...body });
    expect(submitGamePicksMock).not.toHaveBeenCalled();
    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual([toast]));
    expect(screen.queryByTestId('contest-page')).not.toBeInTheDocument();
  });

  it('submits a week with every game picked and its tiebreaker saved, then returns to the contest\'s page', async () => {
    const picked = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers) },
      2: { pick: weekPick(NFL_TEAMS.chiefs) },
      3: { pick: weekPick(NFL_TEAMS.eagles) },
    });
    primeMocks({ week: pickEmWeekFixture({ games: picked, tiebreakerValue: 44, submitRefusal: null }) });
    submitGamePicksMock.mockResolvedValue({
      data: pickEmWeekFixture({ games: picked, tiebreakerValue: 44, status: 'SUBMITTED' }),
    });
    renderPickEmEntry();

    expect(await screen.findByTestId('pick-em-finish-save')).not.toHaveAttribute('aria-disabled');
    fireEvent.click(screen.getByTestId('pick-em-finish-save'));

    expect(await screen.findByTestId('contest-page')).toBeInTheDocument();
    expect(submitGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { contestId: 'contest-1', entryId: 'entry-1', contestSeasonSlotId: 'contest-slot-week-1' },
    }));
  });

  it.each([
    ['PICKS_CLOSED', 'These picks can’t be submitted any more.'],
    ['SLATE_NOT_SET', 'This week’s picks open once its poll is out.'],
  ] as const)('keeps Submit week off for the server\'s reason %s, and says "%s", though every game is picked and the tiebreaker saved', async (submitRefusal, words) => {
    const picked = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers) },
      2: { pick: weekPick(NFL_TEAMS.chiefs) },
      3: { pick: weekPick(NFL_TEAMS.eagles) },
    });
    primeMocks({ week: pickEmWeekFixture({ games: picked, tiebreakerValue: 44, submitRefusal }) });
    renderPickEmEntry();

    expect(await screen.findByTestId('pick-em-finish-save')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('pick-em-finish-section')).toHaveTextContent(words);
  });

  it('stays on the week with the refusal shown when its submit is refused', async () => {
    const picked = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers) },
      2: { pick: weekPick(NFL_TEAMS.chiefs) },
      3: { pick: weekPick(NFL_TEAMS.eagles) },
    });
    primeMocks({ week: pickEmWeekFixture({ games: picked, tiebreakerValue: 44, submitRefusal: null }) });
    submitGamePicksMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Boom' } }, status: 500 });
    renderPickEmEntry();

    fireEvent.click(await screen.findByTestId('pick-em-finish-save'));

    await waitFor(() => expect(submitGamePicksMock).toHaveBeenCalled());
    expect(await screen.findByTestId('pick-em-finish-save')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-page')).not.toBeInTheDocument();
  });

  it('ranks a confidence pool\'s picks on the team picked, sending only the pick and its new value, and shows both picks as the server swapped them', async () => {
    const ranked = (packers: number, chiefs: number) => pickEmWeekFixture({ mode: 'CONFIDENCE', submitRefusal: 'CONFIDENCE_MISSING', games: week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers, { confidence: packers }) },
      2: { pick: weekPick(NFL_TEAMS.chiefs, { confidence: chiefs }) },
      3: { pick: weekPick(NFL_TEAMS.eagles, { confidence: null }) },
    }) });
    primeMocks({ week: ranked(3, 1) });
    saveGamePicksMock.mockResolvedValue({ data: ranked(1, 3) });
    renderPickEmEntry();

    expect(await screen.findByTestId('pick-em-finish-section')).toHaveTextContent('Give every pick a confidence value before you submit.');
    const rank = screen.getByTestId('pick-em-game-1-2-confidence');
    // Named by its team, so a screen reader tells the week's numbers apart.
    expect(rank).toHaveAccessibleName('Confidence, Chiefs');
    expect(within(rank).getAllByRole('option').map((option) => option.textContent)).toEqual(['–', '3 · swaps with GB', '2', '1']);
    getGamePicksMock.mockResolvedValue({ data: ranked(1, 3) });
    fireEvent.change(rank, { target: { value: '3' } });

    await waitFor(() => expect(saveGamePicksMock).toHaveBeenCalledTimes(1));
    expect(savedBody()).toEqual({
      picks: [{ sportEventRoundMatchId: 'match-2', sportEventParticipantId: NFL_TEAMS.chiefs.sportEventParticipantId, confidence: 3 }],
    });
    await waitFor(() => expect(screen.getByTestId('pick-em-game-1-1-confidence')).toHaveValue('1'));
    expect(screen.getByTestId('pick-em-game-1-2-confidence')).toHaveValue('3');
  });

  it('shows no number on a game with nothing picked, and an empty one on a pick not ranked yet', async () => {
    primeMocks({ week: pickEmWeekFixture({ mode: 'CONFIDENCE', games: week1Games({ 3: { pick: weekPick(NFL_TEAMS.eagles) } }) }) });
    renderPickEmEntry();

    expect(await screen.findByTestId('pick-em-game-1-3-confidence')).toHaveValue('');
    expect(screen.queryByTestId('pick-em-game-1-1-confidence')).not.toBeInTheDocument();
  });

  it('names the picked team when its new rank is refused, puts the rank back, and takes the message away when a team pick is then saved', async () => {
    const ranked = week1Games({ 2: { pick: weekPick(NFL_TEAMS.chiefs, { confidence: 2 }) } });
    const week = pickEmWeekFixture({ mode: 'CONFIDENCE', games: ranked });
    primeMocks({ week });
    saveGamePicksMock.mockResolvedValueOnce({ error: { error: { code: 'PREDICTION_GAME_STARTED', kind: 'CONFLICT', message: 'Game started.' } } });
    saveGamePicksMock.mockResolvedValue({ data: { ...week, returnedToDraft: false } });
    renderPickEmEntry();
    fireEvent.change(await screen.findByTestId('pick-em-game-1-2-confidence'), { target: { value: '3' } });
    await waitFor(() => expect(getShownToasts()).toEqual([expect.objectContaining({ title: NFL_TEAMS.chiefs.name, description: 'That game has started, so its pick is locked.' })]));
    await waitFor(() => expect(team(1, 1, NFL_TEAMS.packers.sportEventParticipantId)).not.toHaveAttribute('aria-disabled'));
    expect(screen.getByTestId('pick-em-game-1-2-confidence')).toHaveValue('2');

    fireEvent.click(team(1, 1, NFL_TEAMS.packers.sportEventParticipantId));

    await waitFor(() => expect(screen.getByTestId('pick-em-picks-saved')).toHaveTextContent('Saved'));
    expect(getShownToasts()).toHaveLength(0);
  });

  it('takes a refused team pick\'s message away when a rank is then saved, so no refusal stands beside Saved', async () => {
    const ranked = week1Games({ 2: { pick: weekPick(NFL_TEAMS.chiefs, { confidence: 2 }) } });
    const week = pickEmWeekFixture({ mode: 'CONFIDENCE', games: ranked });
    primeMocks({ week });
    saveGamePicksMock.mockResolvedValueOnce({ error: { error: { code: 'PREDICTION_GAME_STARTED', kind: 'CONFLICT', message: 'Game started.' } } });
    saveGamePicksMock.mockResolvedValue({ data: { ...week, returnedToDraft: false } });
    renderPickEmEntry();
    fireEvent.click(await screen.findByTestId(`pick-em-game-1-1-team-${NFL_TEAMS.packers.sportEventParticipantId}`));
    await waitFor(() => expect(getShownToasts()).toEqual([expect.objectContaining({ title: NFL_TEAMS.packers.name })]));
    await waitFor(() => expect(screen.getByTestId('pick-em-game-1-2-confidence')).toBeEnabled());

    fireEvent.change(screen.getByTestId('pick-em-game-1-2-confidence'), { target: { value: '3' } });

    await waitFor(() => expect(screen.getByTestId('pick-em-picks-saved')).toHaveTextContent('Saved'));
    expect(getShownToasts()).toHaveLength(0);
  });

  it('sends no confidence value when a ranked pick\'s team is changed, leaving it to the server to keep', async () => {
    const ranked = week1Games({ 2: { pick: weekPick(NFL_TEAMS.chiefs, { confidence: 2 }) } });
    primeMocks({ week: pickEmWeekFixture({ mode: 'CONFIDENCE', games: ranked }) });
    saveGamePicksMock.mockResolvedValue({ data: pickEmWeekFixture({ mode: 'CONFIDENCE', games: ranked }) });
    renderPickEmEntry();

    fireEvent.click(await screen.findByTestId(`pick-em-game-1-2-team-${NFL_TEAMS.bills.sportEventParticipantId}`));

    await waitFor(() => expect(saveGamePicksMock).toHaveBeenCalledTimes(1));
    expect(savedBody()).toEqual({
      picks: [{ sportEventRoundMatchId: 'match-2', sportEventParticipantId: NFL_TEAMS.bills.sportEventParticipantId }],
    });
  });

  it('locks a submitted week\'s games that have kicked off and marks them against the result, while the games still to come can change', async () => {
    const underWay = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers) },
      2: { locked: true, revealed: true, status: 'COMPLETED', pick: weekPick(NFL_TEAMS.chiefs, { outcome: 'CORRECT', points: 1 }) },
      3: { locked: true, revealed: true, status: 'IN_PROGRESS', pick: weekPick(NFL_TEAMS.eagles) },
    });
    primeMocks({ week: pickEmWeekFixture({ games: underWay, status: 'SUBMITTED', tiebreakerValue: 44, points: 1, maxPossiblePoints: 3 }) });
    renderPickEmEntry();

    const sunday = await screen.findByTestId('pick-em-game-1-2');
    expect(within(sunday).getByTestId('pick-em-game-1-2-locked')).toHaveTextContent('Locked');
    expect(within(sunday).getByTestId('pick-em-game-1-2-outcome')).toHaveTextContent('1 pt');
    expect(within(sunday).queryAllByRole('radio')).toHaveLength(0);
    expect(team(1, 2, NFL_TEAMS.chiefs.sportEventParticipantId)).toHaveAttribute('data-picked', 'true');
    expect(within(screen.getByTestId('pick-em-game-1-1')).getAllByRole('radio').length).toBeGreaterThan(0);
    expect(screen.getByTestId('pick-em-points')).toHaveTextContent('1 pt');
    expect(screen.getByTestId('pick-em-entry-page-header-meta')).toHaveTextContent('Submitted · each pick locks at the time on its game');
    // Submitted, so the section's button is Save, waiting for a change to the name or the guess.
    expect(screen.getByTestId('pick-em-finish-save')).toBeDisabled();
  });

  it('in a ranked week, shows each ranked team\'s poll rank, marks a game with no ranked team as outside the slate with no pick to make, and says which games count', async () => {
    const [monday, sunday, late] = week1Games({ 1: { inSlate: false } });
    const ranked = { ...sunday, sides: sunday.sides.map((side) => ({ ...side, pollRank: side.team?.sportEventParticipantId === NFL_TEAMS.chiefs.sportEventParticipantId ? 4 : null })) };
    primeMocks({ week: pickEmWeekFixture({ games: [monday, ranked, late], gameCount: 2, slate: { rankedTopN: 25, setAt: '2099-09-07T16:00:00.000Z' } }) });
    renderPickEmEntry();

    expect(await screen.findByTestId('pick-em-slate-set')).toHaveTextContent('This week counts the 2 games with a team in the poll’s Top 25.');
    expect(screen.getByTestId(`pick-em-game-1-2-rank-${NFL_TEAMS.chiefs.sportEventParticipantId}`)).toHaveTextContent('#4');
    expect(screen.queryByTestId(`pick-em-game-1-2-rank-${NFL_TEAMS.bills.sportEventParticipantId}`)).not.toBeInTheDocument();
    expect(screen.getByTestId('pick-em-game-1-1-not-in-slate')).toHaveTextContent('No Top 25 team');
    expect(within(screen.getByTestId('pick-em-game-1-1')).queryAllByRole('radio')).toHaveLength(0);
    expect(within(screen.getByTestId('pick-em-game-1-2')).getAllByRole('radio').length).toBeGreaterThan(0);
  });

  it('before a ranked week\'s poll comes out, says its games are set then and offers no game to pick', async () => {
    primeMocks({ week: pickEmWeekFixture({ games: week1Games({ 1: { inSlate: false }, 2: { inSlate: false }, 3: { inSlate: false } }), gameCount: 0, slate: { rankedTopN: 25, setAt: null } }) });
    renderPickEmEntry();

    expect(await screen.findByTestId('pick-em-slate-waiting')).toHaveTextContent('This week’s games are set when its poll comes out');
    expect(within(screen.getByTestId('pick-em-games')).queryAllByRole('radio')).toHaveLength(0);
    expect(screen.queryByTestId('pick-em-game-1-1-not-in-slate')).not.toBeInTheDocument();
  });

  it('shows no poll ranks or slate line in a pool that picks every game', async () => {
    primeMocks();
    renderPickEmEntry();

    await screen.findByTestId('pick-em-games');
    expect(screen.queryByTestId('pick-em-slate-set')).not.toBeInTheDocument();
    expect(screen.queryByTestId('pick-em-slate-waiting')).not.toBeInTheDocument();
  });

  it('marks a postponed game with the gold Postponed chip and keeps its pick changeable until its new kickoff', async () => {
    const postponed = week1Games({ 2: { status: 'POSTPONED', pick: weekPick(NFL_TEAMS.chiefs) } });
    primeMocks({ week: pickEmWeekFixture({ games: postponed }) });
    renderPickEmEntry();

    const game = await screen.findByTestId('pick-em-game-1-2');
    expect(within(game).getByTestId('pick-em-game-1-2-schedule')).toHaveTextContent('Postponed');
    expect(within(game).queryByTestId('pick-em-game-1-2-locked')).not.toBeInTheDocument();
    expect(within(game).getAllByRole('radio').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('pick-em-game-1-1-schedule')).not.toBeInTheDocument();
  });

  it('tells the entry which of its picks were voided and why, naming the week a moved game went to, saying each no longer counts', async () => {
    primeMocks({ week: pickEmWeekFixture({ voidedPicks: [
      { sportEventRoundMatchId: 'game-moved', team: NFL_TEAMS.bills, reason: 'GAME_MOVED', movedToSlotName: 'Week 15' },
      { sportEventRoundMatchId: 'game-postponed', team: NFL_TEAMS.cowboys, reason: 'GAME_POSTPONED', movedToSlotName: null },
    ] }) });
    renderPickEmEntry();

    const lines = within(await screen.findByTestId('pick-em-voided-picks')).getAllByRole('listitem').map((line) => line.textContent);
    expect(lines).toEqual([
      'Voided: your pick of Bills. Game moved to Week 15, so it doesn\'t count.',
      'Voided: your pick of Cowboys. Game postponed, so it doesn\'t count.',
    ]);
  });

  it('shows no voided-picks notice on a week with none', async () => {
    primeMocks();
    renderPickEmEntry();

    await screen.findByTestId('pick-em-picks');
    expect(screen.queryByTestId('pick-em-voided-picks')).not.toBeInTheDocument();
  });

  it('shows each team\'s spread beside it in a pool scored against the spread, "PK" for a pick\'em game, and marks a game on the spread a push', async () => {
    const games = week1Games({
      1: { sides: awayAtHomeSides(NFL_TEAMS.bears, NFL_TEAMS.packers, { spread: 0 }) },
      2: { sides: awayAtHomeSides(NFL_TEAMS.bills, NFL_TEAMS.chiefs, { spread: 3 }), locked: true, revealed: true, status: 'COMPLETED', pick: weekPick(NFL_TEAMS.chiefs, { outcome: 'PUSH', points: 0 }) },
      3: { sides: awayAtHomeSides(NFL_TEAMS.cowboys, NFL_TEAMS.eagles, { spread: -6.5 }) },
    });
    primeMocks({ week: pickEmWeekFixture({ games, againstTheSpread: true }) });
    renderPickEmEntry();

    await screen.findByTestId('pick-em-games');
    expect(screen.getByTestId(`pick-em-game-1-2-spread-${NFL_TEAMS.chiefs.sportEventParticipantId}`)).toHaveTextContent('-3');
    expect(screen.getByTestId(`pick-em-game-1-2-spread-${NFL_TEAMS.bills.sportEventParticipantId}`)).toHaveTextContent('+3');
    expect(screen.getByTestId(`pick-em-game-1-3-spread-${NFL_TEAMS.cowboys.sportEventParticipantId}`)).toHaveTextContent('-6.5');
    expect(screen.getByTestId(`pick-em-game-1-1-spread-${NFL_TEAMS.packers.sportEventParticipantId}`)).toHaveTextContent('PK');
    expect(screen.getByTestId('pick-em-game-1-2-outcome')).toHaveTextContent('Push');
  });

  it('shows no spreads in a pool picked straight up, even when the games have them', async () => {
    primeMocks({ week: pickEmWeekFixture({ games: week1Games({ 2: { sides: awayAtHomeSides(NFL_TEAMS.bills, NFL_TEAMS.chiefs, { spread: 3 }) } }) }) });
    renderPickEmEntry();

    await screen.findByTestId('pick-em-games');
    expect(screen.queryByTestId(`pick-em-game-1-2-spread-${NFL_TEAMS.chiefs.sportEventParticipantId}`)).not.toBeInTheDocument();
  });

  it('shows no week picker in a contest of one week, which has no other week to turn to', async () => {
    primeMocks();
    const oneWeek = pickEmContestFixture();
    getContestMock.mockResolvedValue({ data: { contest: { ...oneWeek, coveredSlots: oneWeek.coveredSlots.slice(0, 1), sportEvents: oneWeek.sportEvents.slice(0, 1) } } });
    renderPickEmEntry();

    await screen.findByTestId('pick-em-games');
    expect(screen.queryByTestId('pick-em-week-switcher')).not.toBeInTheDocument();
  });

  it('switches weeks, reading the chosen week\'s picks, and notes each week\'s status in the switcher', async () => {
    primeMocks();
    renderPickEmEntry();

    const switcher = await screen.findByTestId('pick-em-week-switcher');
    expect(within(switcher).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Week 1, Not submitted',
      'Week 2, Submitted',
    ]);
    fireEvent.change(switcher, { target: { value: 'contest-slot-week-2' } });

    await waitFor(() => expect(getGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { contestId: 'contest-1', entryId: 'entry-1', contestSeasonSlotId: 'contest-slot-week-2' },
    })));
  });

  it('names the pick pressed and gives the server\'s refusal in the week\'s own words in the app-level message, and reads the week again', async () => {
    primeMocks();
    saveGamePicksMock.mockResolvedValue({ error: { error: { code: 'PREDICTION_GAME_STARTED', kind: 'CONFLICT', message: 'Game started.' } } });
    renderPickEmEntry();

    fireEvent.click(await screen.findByTestId(`pick-em-game-1-2-team-${NFL_TEAMS.bills.sportEventParticipantId}`));

    // The refusal names the pick pressed, in the app-level message, and no notice is drawn on the page.
    await waitFor(() => expect(getShownToasts()).toEqual([
      expect.objectContaining({ title: NFL_TEAMS.bills.name, description: 'That game has started, so its pick is locked.', tone: 'danger' }),
    ]));
    expect(screen.queryByTestId('pick-em-pick-error')).not.toBeInTheDocument();
    await waitFor(() => expect(getGamePicksMock).toHaveBeenCalledTimes(2));
  });
});

describe('Survivor contest entry page', () => {
  afterEach(() => {
    for (const mock of [
      getContestMock, getGamePicksMock, getLeagueMock, getSelectionStateMock,
      getContestEntryMock, saveGamePicksMock, submitGamePicksMock,
    ]) {
      mock.mockReset();
    }
  });

  function primeSurvivor(week = survivorWeekFixture()) {
    primeMocks({ week });
    getContestMock.mockResolvedValue({ data: { contest: pickEmContestFixture({ contestType: 'SURVIVOR' }) } });
  }

  it('asks for one winner, marks a team used in another week with that week\'s name (Week 5 in a contest from Week 5) and refuses its tap, and shows no tiebreaker or points', async () => {
    primeSurvivor();
    renderPickEmEntry();

    expect(await screen.findByTestId('contest-entry-builder-heading')).toHaveTextContent('Pick a winner');
    const bills = team(1, 2, NFL_TEAMS.bills.sportEventParticipantId);
    expect(bills).toHaveAttribute('aria-disabled', 'true');
    expect(bills).toHaveTextContent('Used · Week 5');
    expect(team(1, 2, NFL_TEAMS.chiefs.sportEventParticipantId)).toBeEnabled();
    expect(screen.getByTestId('survivor-pick')).toHaveTextContent('None yet');
    expect(screen.getByTestId('survivor-status')).toHaveTextContent('In');
    expect(screen.getByTestId('pick-em-finish-section')).toHaveTextContent('Make your one pick before you submit.');
    expect(screen.queryByTestId('pick-em-finish-tiebreakerValue')).not.toBeInTheDocument();
    expect(screen.queryByTestId('pick-em-points')).not.toBeInTheDocument();
    expect(screen.getByTestId('pick-em-entry-page-header-meta')).toHaveTextContent(/^Not submitted · submit by /);
  });

  it('saves the tapped team as the week\'s one pick and names it', async () => {
    primeSurvivor();
    saveGamePicksMock.mockResolvedValue({
      data: survivorWeekFixture({ games: week1Games({ 3: { pick: weekPick(NFL_TEAMS.eagles) } }), submitRefusal: null }),
    });
    renderPickEmEntry();

    fireEvent.click(await screen.findByTestId(`pick-em-game-1-3-team-${NFL_TEAMS.eagles.sportEventParticipantId}`));

    await waitFor(() => expect(saveGamePicksMock).toHaveBeenCalledTimes(1));
    expect(savedBody()).toEqual({ picks: [{ sportEventRoundMatchId: 'match-3', sportEventParticipantId: NFL_TEAMS.eagles.sportEventParticipantId }] });
    await waitFor(() => expect(screen.getByTestId('survivor-pick')).toHaveTextContent('Eagles'));
    await waitFor(() => expect(screen.getByTestId('pick-em-picks-saved')).toHaveTextContent('Saved'));
    expect(getShownToasts()).toHaveLength(0);
    expect(screen.getByTestId('pick-em-finish-save')).not.toHaveAttribute('aria-disabled');
  });

  it.each([
    ['SURVIVED', 'Survived', 'CORRECT'],
    ['LIFE_LOST', 'Life lost', 'BUSTED'],
    ['ELIMINATED', 'Out', 'BUSTED'],
    ['PENDING', 'Pending', 'PENDING'],
  ] as const)('marks a locked survivor pick by its week outcome from the API: a %s week reads "%s"', async (survivorOutcome, mark, outcome) => {
    const pick = weekPick(NFL_TEAMS.eagles, { outcome, survivorOutcome });
    primeSurvivor(survivorWeekFixture({ games: week1Games({ 3: { pick, locked: true } }), submitRefusal: 'PICKS_CLOSED' }));
    renderPickEmEntry();

    expect(await screen.findByTestId('pick-em-game-1-3-outcome')).toHaveTextContent(new RegExp(`^${mark}$`));
  });

  it('names the team pressed and says in product copy that it was used, when the server refuses a used team', async () => {
    primeSurvivor(survivorWeekFixture({ survivor: { eliminatedInSlotId: null, slotWeeks: [{ contestSeasonSlotId: 'contest-slot-week-1', weekNumber: 1, name: 'Week 1', roundOfEvent: false }] } }));
    saveGamePicksMock.mockResolvedValue({ error: { error: { code: 'PREDICTION_TEAM_ALREADY_USED', kind: 'CONFLICT', message: 'Team already used.' } } });
    renderPickEmEntry();

    fireEvent.click(await screen.findByTestId(`pick-em-game-1-2-team-${NFL_TEAMS.chiefs.sportEventParticipantId}`));

    await waitFor(() => expect(getShownToasts()).toEqual([
      expect.objectContaining({ title: NFL_TEAMS.chiefs.name, description: 'You picked that team in another week or round. Each team can be picked once.', tone: 'danger' }),
    ]));
  });
});

describe('Playoff survivor entry page', () => {
  afterEach(() => {
    for (const mock of [
      getContestMock, getGamePicksMock, getLeagueMock, getSelectionStateMock,
      getContestEntryMock, saveGamePicksMock, submitGamePicksMock, listEventRoundsMock,
    ]) {
      mock.mockReset();
    }
  });

  /** Each round read on its own covered slot (18.A0): round 1 played and picked, round 2 to pick. */
  function primePlayoff(overrides: Parameters<typeof playoffSurvivorFixture>[0] = {}) {
    primeMocks();
    getGamePicksMock.mockImplementation(({ path }: { path: { contestSeasonSlotId: string } }) =>
      Promise.resolve({ data: playoffSurvivorFixture(overrides, path.contestSeasonSlotId === 'slot-round-1' ? 1 : 2) }));
    getContestMock.mockResolvedValue({ data: { contest: playoffSurvivorContestFixture() } });
    getContestEntryMock.mockResolvedValue({ data: playoffEntry() });
  }

  /** The entry's rounds as the API answers them: the first played, the second its page opens on, still to pick. */
  function playoffEntry() {
    const answer = pickEmEntryFixture('entry-1');
    return {
      ...answer,
      entry: {
        ...answer.entry,
        slots: [
          { contestSeasonSlotId: 'slot-round-1', status: 'SUBMITTED' as const, editRefusal: 'LOCKED' as const },
          { contestSeasonSlotId: 'slot-round-2', status: 'DRAFT' as const, editRefusal: null },
        ],
        shownSlotId: 'slot-round-2',
      },
    };
  }

  it('names a playoff survivor pool\'s rounds by the contest\'s covered slots, with no read of the event\'s rounds', async () => {
    primePlayoff();
    renderPickEmEntry();

    const switcher = await screen.findByTestId('pick-em-week-switcher');
    expect(within(switcher).getAllByRole('option').map((option) => option.textContent)).toEqual([
      expect.stringMatching(/^Conference Championship, /),
      expect.stringMatching(/^Super Bowl, /),
    ]);
    expect(listEventRoundsMock).not.toHaveBeenCalled();
  });

  it('opens on the round the API names, marks the earlier round\'s team used in that round, and says the round is not submitted yet', async () => {
    primePlayoff();
    renderPickEmEntry();

    const switcher = await screen.findByTestId('pick-em-week-switcher');
    expect(within(switcher).getAllByRole('option').map((option) => option.textContent)).toEqual([
      expect.stringMatching(/^Conference Championship, /),
      expect.stringMatching(/^Super Bowl, /),
    ]);
    expect(switcher).toHaveValue('slot-round-2');
    const bills = team(2, 1, NFL_TEAMS.bills.sportEventParticipantId);
    expect(bills).toHaveAttribute('aria-disabled', 'true');
    expect(bills).toHaveTextContent('Used · Conference Championship');
    expect(team(2, 1, NFL_TEAMS.eagles.sportEventParticipantId)).toBeEnabled();
    expect(screen.queryByTestId('pick-em-game-1-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('pick-em-game-2-1')).toBeInTheDocument();
    expect(screen.getByTestId('survivor-pick')).toHaveTextContent('None yet');
    // A round is a week of its own (18.A0): with no pick yet it is not submitted, like any week.
    expect(screen.getByTestId('pick-em-entry-page-header-meta')).toHaveTextContent(/^Not submitted · submit by /);
  });

  it('offers a survivor\'s games as one set of choices, since one team is picked among them all', async () => {
    primePlayoff();
    renderPickEmEntry();

    const set = await screen.findByRole('radiogroup', { name: 'Pick a winner' });
    expect(set).toContainElement(team(2, 1, NFL_TEAMS.eagles.sportEventParticipantId));
  });

  it('labels a playoff survivor\'s slot picker Round, as its button says Submit round, not Week', async () => {
    primePlayoff();
    renderPickEmEntry();

    await screen.findByTestId('pick-em-week-switcher');
    expect(screen.getByLabelText('Round')).toHaveAttribute('data-testid', 'pick-em-week-switcher');
    expect(screen.queryByLabelText('Week')).not.toBeInTheDocument();
    expect(screen.getByTestId('pick-em-finish-save')).toHaveTextContent('Submit round');
  });

  // #704: a tennis survivor pool picks players to win matches.
  it('words a tennis survivor round\'s help in its sport\'s own nouns: a player to pick, locking when its match starts', async () => {
    primePlayoff();
    getContestMock.mockResolvedValue({ data: { contest: playoffSurvivorContestFixture({ sport: 'TENNIS' }) } });
    renderPickEmEntry();

    expect(await screen.findByTestId('pick-em-entry-page-header-meta')).toHaveTextContent(/^Not submitted · submit by /);
    fireEvent.click(screen.getByTestId('contest-entry-builder-heading-help'));
    expect(screen.getByTestId('contest-entry-builder-heading-help-callout')).toHaveTextContent(/^Tap the one player you think wins this round\..*Your pick locks when its match starts\./);
    expect(screen.getByTestId('pick-em-finish-save')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('pick-em-finish-section')).toHaveTextContent('Make your one pick before you submit.');
    expect(screen.getByTestId('pick-em-finish-section')).not.toHaveTextContent(/\bgames?\b|\bteams?\b/);
  });

  it('never says game or team in the reason a tennis pick\'em week cannot be submitted', async () => {
    primeMocks();
    getContestMock.mockResolvedValue({ data: { contest: pickEmContestFixture({ sport: 'TENNIS' }) } });
    renderPickEmEntry();

    expect(await screen.findByTestId('pick-em-finish-section')).toHaveTextContent('Make every pick before you submit.');
    expect(screen.getByTestId('pick-em-finish-section')).not.toHaveTextContent(/\bgames?\b|\bteams?\b/);
  });
});
