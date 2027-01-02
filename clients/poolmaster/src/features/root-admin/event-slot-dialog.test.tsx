import { SlotKind } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SlotStatusMoveConsequenceDto, SportEventRoundMatchDto, SportEventSlotTiebreakerDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { homeAwayMatchFixture } from '@/features/contests/test/match-fixtures';
import { roundSlot } from '@/features/contests/test/round-slots';
import { EventSlotDialog } from './event-slot-dialog';
import { seasonSlotFixture } from './sport-test-fixtures';

// A slot's dialog on the Event page's Slots tab, with its tiebreaker game (#2048): the game the
// rule or a root admin chose, and Edit choosing another until it starts.

const { chooseMock, getSeatsMock, listMovesMock, listTiebreakersMock, mockLogger, setSeatsMock, setStatusMock } = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockReturnValue(logger);
  return { chooseMock: vi.fn(), getSeatsMock: vi.fn(), listMovesMock: vi.fn(), listTiebreakersMock: vi.fn(), mockLogger: logger, setSeatsMock: vi.fn(), setStatusMock: vi.fn() };
});

const WEEK = seasonSlotFixture({ id: 'week-18', key: 'WEEK_18', slotKind: 'WEEK', weekNumber: 18, seriesGames: 1, label: null, isTestData: false });

function match(overrides: Pick<SportEventRoundMatchDto, 'id' | 'matchNumber'> & { home: string; away: string }): SportEventRoundMatchDto {
  return homeAwayMatchFixture({ sportEventId: 'evt-1', roundNumber: 1, slot: roundSlot(SlotKind.WEEK, null, 18), ...overrides });
}

const team = (id: string, name: string) => ({ id, name, seedNumber: null });

bindApiMocks({
  listEventSlotTiebreakers: listTiebreakersMock,
  chooseEventSlotTiebreakerGame: chooseMock,
  setEventSlotStatus: setStatusMock,
  listEventSlotStatusMoves: listMovesMock,
  getSeasonSlotBracketSeats: getSeatsMock,
  setSeasonSlotBracketSeats: setSeatsMock,
  getEventSchedule: vi.fn(() => ({
    data: {
      matches: [
        match({ id: 'm-1', matchNumber: 1, home: 'owls', away: 'hawks' }),
        match({ id: 'm-2', matchNumber: 2, home: 'crows', away: 'doves' }),
      ],
    },
  })),
  listEventBracketTeams: vi.fn(() => ({ data: { teams: [team('owls', 'Owls'), team('hawks', 'Hawks'), team('crows', 'Crows'), team('doves', 'Doves')] } })),
});

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

afterEach(() => vi.clearAllMocks());

/** A slot with no bracket seats, as every slot but a seated postseason's answers. */
const NO_SEATS = { seasonSlotId: 'week-18', editable: false, namesEditable: true, groups: [], teams: [], seats: [] };
beforeEach(() => getSeatsMock.mockImplementation(() => ({ data: { slot: NO_SEATS } })));

function tiebreaker(overrides: Partial<SportEventSlotTiebreakerDto> = {}): SportEventSlotTiebreakerDto {
  return {
    seasonSlotId: WEEK.id,
    tiebreakerGameId: 'g-2',
    chosenAt: null,
    chosenByUserId: null,
    editable: true,
    games: [
      { id: 'g-1', sportEventRoundMatchId: 'm-1', gameNumber: 1, scheduledDate: '2027-01-10T18:00:00.000Z', status: 'SCHEDULED', moved: false, choosable: true },
      { id: 'g-2', sportEventRoundMatchId: 'm-2', gameNumber: 1, scheduledDate: '2027-01-12T01:15:00.000Z', status: 'SCHEDULED', moved: false, choosable: true },
    ],
    ...overrides,
  };
}

function renderDialog(slot = WEEK) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <EventSlotDialog eventId="evt-1" onClose={vi.fn()} slot={slot} />
    </QueryClientProvider>,
  );
}

const testId = 'root-admin-event-slot-dialog';

describe('EventSlotDialog, a slot\'s tiebreaker game', () => {
  it('names the game the rule chose by its pairing, and says the rule chose it', async () => {
    listTiebreakersMock.mockResolvedValue({ data: { slots: [tiebreaker()] } });
    renderDialog();

    await waitFor(() => expect(screen.getByTestId(`${testId}-tiebreaker`)).toHaveTextContent('Doves @ Crows'));
    expect(screen.getByTestId(`${testId}-tiebreaker-chosen`)).toHaveTextContent('By the rule');
  });

  it('says a root admin chose it, and when', async () => {
    listTiebreakersMock.mockResolvedValue({ data: { slots: [tiebreaker({ tiebreakerGameId: 'g-1', chosenAt: '2027-01-09T12:00:00.000Z', chosenByUserId: 'admin-1' })] } });
    renderDialog();

    await waitFor(() => expect(screen.getByTestId(`${testId}-tiebreaker`)).toHaveTextContent('Hawks @ Owls'));
    expect(screen.getByTestId(`${testId}-tiebreaker-chosen`)).toHaveTextContent('By a root admin');
  });

  it('chooses another game with Edit, sending the game picked for the slot', async () => {
    listTiebreakersMock.mockResolvedValue({ data: { slots: [tiebreaker()] } });
    chooseMock.mockResolvedValue({ data: { slot: tiebreaker({ tiebreakerGameId: 'g-1', chosenAt: '2027-01-09T12:00:00.000Z', chosenByUserId: 'admin-1' }) } });
    renderDialog();

    await waitFor(() => expect(screen.getByTestId(`${testId}-tiebreaker`)).toHaveTextContent('Doves @ Crows'));
    await userEvent.click(screen.getByTestId(`${testId}-edit`));
    await userEvent.selectOptions(screen.getByTestId(`${testId}-tiebreaker-input`), 'g-1');
    await userEvent.click(screen.getByTestId(`${testId}-save`));

    await waitFor(() => expect(chooseMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'evt-1', seasonSlotId: WEEK.id }, body: { gameId: 'g-1' } })));
  });

  it('puts the game back when an edit is cancelled, sending nothing', async () => {
    listTiebreakersMock.mockResolvedValue({ data: { slots: [tiebreaker()] } });
    renderDialog();

    await waitFor(() => expect(screen.getByTestId(`${testId}-tiebreaker`)).toHaveTextContent('Doves @ Crows'));
    await userEvent.click(screen.getByTestId(`${testId}-edit`));
    await userEvent.selectOptions(screen.getByTestId(`${testId}-tiebreaker-input`), 'g-1');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(await screen.findByTestId(`${testId}-tiebreaker`)).toHaveTextContent('Doves @ Crows');
    await userEvent.click(screen.getByTestId(`${testId}-edit`));
    expect(screen.getByTestId(`${testId}-tiebreaker-input`)).toHaveValue('g-2');
    expect(chooseMock).not.toHaveBeenCalled();
  });

  it('offers only the games the API says can be chosen', async () => {
    listTiebreakersMock.mockResolvedValue({ data: { slots: [tiebreaker({ games: tiebreaker().games.map((game) => (game.id === 'g-1' ? { ...game, choosable: false } : game)) })] } });
    renderDialog();

    await waitFor(() => expect(screen.getByTestId(`${testId}-tiebreaker`)).toHaveTextContent('Doves @ Crows'));
    await userEvent.click(screen.getByTestId(`${testId}-edit`));

    const options = within(screen.getByTestId(`${testId}-tiebreaker-input`)).getAllByRole('option');
    expect(options.map((option) => option.getAttribute('value'))).toEqual(['g-2']);
  });

  it('offers no Edit once the chosen game has started', async () => {
    listTiebreakersMock.mockResolvedValue({ data: { slots: [tiebreaker({ editable: false, games: tiebreaker().games.map((game) => ({ ...game, choosable: false })) })] } });
    renderDialog();

    await waitFor(() => expect(screen.getByTestId(`${testId}-tiebreaker`)).toHaveTextContent('Doves @ Crows'));
    expect(screen.queryByTestId(`${testId}-edit`)).not.toBeInTheDocument();
  });
});

describe('EventSlotDialog, a slot\'s status set by hand', () => {
  const COMPLETE: SlotStatusMoveConsequenceDto = {
    toStatus: 'COMPLETED',
    resultsFinal: false,
    matches: 16,
    matchesNotDecided: 2,
    settles: { contests: 14, leagues: 9 },
    finishes: { contests: 3, leagues: 2 },
    eventMayStillBeMade: false,
    eventBecomes: 'COMPLETED',
    undoable: false,
  };
  const CANCEL: SlotStatusMoveConsequenceDto = {
    toStatus: 'CANCELLED',
    settles: { contests: 1, leagues: 1 },
    finishes: { contests: 0, leagues: 0 },
    eventMayStillBeMade: false,
    eventBecomes: null,
    undoable: false,
  };
  const movesAnswer = (moves: SlotStatusMoveConsequenceDto[]) => ({ data: { seasonSlotId: WEEK.id, moves } });

  it('offers Start, Complete and Cancel slot for the statuses the API allows, and none for a completed slot', () => {
    listTiebreakersMock.mockResolvedValue({ data: { slots: [tiebreaker()] } });
    const { unmount } = renderDialog({ ...WEEK, status: 'SCHEDULED', allowedStatusMoves: ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'] });

    expect(screen.getByTestId(`${testId}-status-IN_PROGRESS`)).toHaveTextContent('Start…');
    expect(screen.getByTestId(`${testId}-status-COMPLETED`)).toHaveTextContent('Complete…');
    expect(screen.getByTestId(`${testId}-status-CANCELLED`)).toHaveTextContent('Cancel slot…');
    expect(listMovesMock).not.toHaveBeenCalled();
    unmount();

    renderDialog({ ...WEEK, status: 'COMPLETED', allowedStatusMoves: [], statusSetAt: '2027-01-11T12:00:00.000Z' });
    expect(screen.queryByTestId(`${testId}-status-COMPLETED`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`${testId}-status-set`)).toHaveTextContent('By a root admin');
  });

  it('says in the Complete confirm what the API answered the move will do, and completes the slot only on "Complete and settle"', async () => {
    listTiebreakersMock.mockResolvedValue({ data: { slots: [tiebreaker()] } });
    listMovesMock.mockResolvedValue(movesAnswer([COMPLETE, CANCEL]));
    setStatusMock.mockResolvedValue({ data: { seasonSlotId: WEEK.id, consequence: COMPLETE } });
    renderDialog({ ...WEEK, status: 'IN_PROGRESS', allowedStatusMoves: ['COMPLETED', 'CANCELLED'] });

    expect(screen.getByTestId(`${testId}-status-set`)).toHaveTextContent('By its games');
    await userEvent.click(screen.getByTestId(`${testId}-status-COMPLETED`));

    const modal = await screen.findByTestId(`${testId}-status-modal`);
    expect(modal).toHaveTextContent('Complete Week 18?');
    await waitFor(() => expect(screen.getByTestId(`${testId}-status-consequence`)).toHaveTextContent(
      'The slot\'s results are not final: 2 of 16 not decided. Contests are scored on the results as they stand. '
      + 'Completing settles 14 contests in 9 leagues. 3 contests in 2 leagues go Final with it, and their leagues are emailed the results. '
      + 'The event becomes Completed. This cannot be undone.',
    ));
    expect(listMovesMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'evt-1', seasonSlotId: WEEK.id } }));
    expect(setStatusMock).not.toHaveBeenCalled();
    expect(screen.getByTestId(`${testId}-status-confirm`)).toHaveTextContent('Complete and settle');
    await userEvent.click(screen.getByTestId(`${testId}-status-confirm`));

    await waitFor(() => expect(setStatusMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'evt-1', seasonSlotId: WEEK.id }, body: { toStatus: 'COMPLETED' } })));
  });

  it('names the Cancel confirm\'s buttons "Keep the slot" and "Cancel slot and settle", and keeping the slot sends nothing', async () => {
    listTiebreakersMock.mockResolvedValue({ data: { slots: [tiebreaker()] } });
    listMovesMock.mockResolvedValue(movesAnswer([COMPLETE, CANCEL]));
    renderDialog({ ...WEEK, status: 'IN_PROGRESS', allowedStatusMoves: ['COMPLETED', 'CANCELLED'] });

    await userEvent.click(screen.getByTestId(`${testId}-status-CANCELLED`));
    const modal = await screen.findByTestId(`${testId}-status-modal`);
    await waitFor(() => expect(screen.getByTestId(`${testId}-status-consequence`)).toHaveTextContent(
      'Cancelling settles 1 contest in 1 league. None of them goes Final yet, so no results emails go out. This cannot be undone.',
    ));
    expect(screen.getByTestId(`${testId}-status-confirm`)).toHaveTextContent('Cancel slot and settle');
    await userEvent.click(within(modal).getByRole('button', { name: 'Keep the slot' }));

    await waitFor(() => expect(screen.queryByTestId(`${testId}-status-modal`)).not.toBeInTheDocument());
    expect(setStatusMock).not.toHaveBeenCalled();
  });

  it('keeps the confirm disabled while the API\'s answer is not in, when it fails, and when it no longer offers the move', async () => {
    listTiebreakersMock.mockResolvedValue({ data: { slots: [tiebreaker()] } });
    listMovesMock.mockResolvedValueOnce({ error: { error: { code: 'SEASON_SLOT_NOT_FOUND', kind: 'NOT_FOUND', message: 'That slot is not one of the event\'s.' } }, response: { status: 404 } });
    renderDialog({ ...WEEK, status: 'IN_PROGRESS', allowedStatusMoves: ['COMPLETED', 'CANCELLED'] });

    await userEvent.click(screen.getByTestId(`${testId}-status-COMPLETED`));
    expect(await screen.findByTestId(`${testId}-status-confirm`)).toBeDisabled();
    await waitFor(() => expect(screen.getByTestId(`${testId}-status-consequence`)).toHaveTextContent('Slot not found.'));
    expect(screen.getByTestId(`${testId}-status-confirm`)).toBeDisabled();
    await userEvent.click(within(screen.getByTestId(`${testId}-status-modal`)).getByRole('button', { name: 'Cancel' }));

    listMovesMock.mockResolvedValue(movesAnswer([CANCEL]));
    await userEvent.click(await screen.findByTestId(`${testId}-status-COMPLETED`));
    await waitFor(() => expect(screen.getByTestId(`${testId}-status-consequence`)).toHaveTextContent('The slot can no longer take this status.'));
    expect(screen.getByTestId(`${testId}-status-confirm`)).toBeDisabled();
    expect(setStatusMock).not.toHaveBeenCalled();
  });

  it('shows the API\'s refusal in the confirm and keeps it open', async () => {
    listTiebreakersMock.mockResolvedValue({ data: { slots: [tiebreaker()] } });
    listMovesMock.mockResolvedValue(movesAnswer([CANCEL]));
    setStatusMock.mockResolvedValue({ error: { error: { code: 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED', kind: 'CONFLICT', message: 'The slot cannot be set to that status from where it stands now. Reload to see its status.' } }, response: { status: 409 } });
    renderDialog({ ...WEEK, status: 'SCHEDULED', allowedStatusMoves: ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'] });

    await userEvent.click(screen.getByTestId(`${testId}-status-CANCELLED`));
    await waitFor(() => expect(screen.getByTestId(`${testId}-status-confirm`)).toBeEnabled());
    await userEvent.click(screen.getByTestId(`${testId}-status-confirm`));

    expect(await screen.findByTestId(`${testId}-status-modal`)).toHaveTextContent('Reload to see its status');
    expect(mockLogger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'event.slot.status.set.failed' }), expect.any(String));
  });
});

describe('EventSlotDialog, a postseason slot\'s seeds', () => {
  const SEMIFINAL = seasonSlotFixture({ id: 'sf', key: 'SEMIFINAL', slotKind: 'SEMIFINAL', seriesGames: 7, label: null, isTestData: false });
  const seats = (editable: boolean) => ({
    seasonSlotId: 'sf',
    editable,
    groups: [{ id: 'west', name: 'West', conferenceId: 'conf-west' }],
    teams: [{ participantId: 'p-owls', name: 'Owls' }, { participantId: 'p-hawks', name: 'Hawks' }],
    seats: [
      // The choices are the API's (#3295): Owls holds seat 1, so seat 2 offers only Hawks.
      { id: 'seat-1', seedGroupId: 'west', groupSetPerSeason: false, seed: 1, matchNumber: 1, participantId: 'p-owls', choices: [{ participantId: 'p-owls', name: 'Owls' }, { participantId: 'p-hawks', name: 'Hawks' }], groupChoices: [] },
      { id: 'seat-2', seedGroupId: 'west', groupSetPerSeason: false, seed: 2, matchNumber: 1, participantId: null, choices: [{ participantId: 'p-hawks', name: 'Hawks' }], groupChoices: [] },
    ],
  });

  it('says how many of the slot\'s seats are set, and leaves the Seeds fact out of a slot with none', async () => {
    getSeatsMock.mockImplementation(() => ({ data: { slot: seats(true) } }));
    listTiebreakersMock.mockImplementation(() => ({ data: { slots: [] } }));
    renderDialog(SEMIFINAL);
    expect(await screen.findByTestId(`${testId}-seeds`)).toHaveTextContent('1 of 2 set');
  });

  it('offers an empty seat only the teams the API answers for it, leaving out a team another seat holds, and sends only the seat that changed', async () => {
    getSeatsMock.mockImplementation(() => ({ data: { slot: seats(true) } }));
    listTiebreakersMock.mockImplementation(() => ({ data: { slots: [] } }));
    setSeatsMock.mockImplementation(() => ({ data: { slot: seats(true) } }));
    renderDialog(SEMIFINAL);

    await userEvent.click(await screen.findByTestId(`${testId}-seeds-edit`));
    const seatsDialog = await screen.findByTestId('root-admin-season-slot-seats-dialog');
    const seat = within(seatsDialog).getByTestId('root-admin-season-slot-seats-dialog-seat-seat-2');
    expect(within(seat).getAllByRole('option').map((option) => option.textContent)).toEqual(['Empty', 'Hawks']);
    await userEvent.selectOptions(seat, 'p-hawks');
    await userEvent.click(within(seatsDialog).getByRole('button', { name: 'Save seeds' }));

    await waitFor(() => expect(setSeatsMock).toHaveBeenCalledTimes(1));
    expect(setSeatsMock.mock.calls[0]?.[0]).toMatchObject({ path: { seasonSlotId: 'sf' }, body: { seats: [{ seatId: 'seat-2', participantId: 'p-hawks' }] } });
  });

  it('shows the API\'s refusal of the seeds and keeps the seats dialog open, and closes it on Cancel without saving', async () => {
    getSeatsMock.mockImplementation(() => ({ data: { slot: seats(true) } }));
    listTiebreakersMock.mockImplementation(() => ({ data: { slots: [] } }));
    setSeatsMock.mockImplementation(() => ({ error: { error: { code: 'BRACKET_SEAT_TEAM_TAKEN', kind: 'CONFLICT', message: 'That team already holds a seat.' } }, response: { status: 422 } }));
    renderDialog(SEMIFINAL);

    await userEvent.click(await screen.findByTestId(`${testId}-seeds-edit`));
    const seatsDialog = await screen.findByTestId('root-admin-season-slot-seats-dialog');
    await userEvent.selectOptions(within(seatsDialog).getByTestId('root-admin-season-slot-seats-dialog-seat-seat-1'), 'p-hawks');
    await userEvent.click(within(seatsDialog).getByRole('button', { name: 'Save seeds' }));

    expect(await screen.findByTestId('root-admin-season-slot-seats-dialog')).toHaveTextContent('That team already holds another seat.');
    expect(mockLogger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'season.slot.seats.set.failed' }), expect.any(String));
    await userEvent.click(within(screen.getByTestId('root-admin-season-slot-seats-dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('root-admin-season-slot-seats-dialog')).not.toBeInTheDocument());
    expect(setSeatsMock).toHaveBeenCalledTimes(1);
  });

  it('offers a seat whose group the API did not list the teams the API answers for it, and labels its seat by its seed alone', async () => {
    const slot = seats(true);
    getSeatsMock.mockImplementation(() => ({ data: { slot: {
      ...slot,
      seats: [...slot.seats, { id: 'seat-3', seedGroupId: 'east', groupSetPerSeason: false, seed: 1, matchNumber: 2, participantId: null, choices: [{ participantId: 'p-owls', name: 'Owls' }, { participantId: 'p-hawks', name: 'Hawks' }], groupChoices: [] }],
    } } }));
    listTiebreakersMock.mockImplementation(() => ({ data: { slots: [] } }));
    renderDialog(SEMIFINAL);

    await userEvent.click(await screen.findByTestId(`${testId}-seeds-edit`));
    const seatsDialog = await screen.findByTestId('root-admin-season-slot-seats-dialog');
    expect(within(within(seatsDialog).getByTestId('root-admin-season-slot-seats-dialog-seat-seat-3')).getAllByRole('option').map((option) => option.textContent)).toEqual(['Empty', 'Owls', 'Hawks']);
    expect(seatsDialog).toHaveTextContent('Seed 1');
  });

  it('offers no Set seeds once the event is released', async () => {
    getSeatsMock.mockImplementation(() => ({ data: { slot: seats(false) } }));
    listTiebreakersMock.mockImplementation(() => ({ data: { slots: [] } }));
    renderDialog(SEMIFINAL);
    await screen.findByTestId(`${testId}-seeds`);
    expect(screen.queryByTestId(`${testId}-seeds-edit`)).not.toBeInTheDocument();
  });
});
