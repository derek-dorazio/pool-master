import { SlotKind } from '@poolmaster/shared/domain';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SportEventRoundMatchDto, SportEventSlotTiebreakerDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { homeAwayMatchFixture } from '@/features/contests/test/match-fixtures';
import { roundSlot } from '@/features/contests/test/round-slots';
import { EventSlotDialog } from './event-slot-dialog';
import { fieldEntryFixture, participantFixture, seasonSlotFixture } from './sport-test-fixtures';

// A slot's dialog on the Event page's Slots tab, with its tiebreaker game (#2048): the game the
// rule or a root admin chose, and Edit choosing another until it starts.

const { chooseMock, getSeatsMock, listTiebreakersMock, mockLogger, setSeatsMock, setStatusMock } = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockReturnValue(logger);
  return { chooseMock: vi.fn(), getSeatsMock: vi.fn(), listTiebreakersMock: vi.fn(), mockLogger: logger, setSeatsMock: vi.fn(), setStatusMock: vi.fn() };
});

const WEEK = seasonSlotFixture({ id: 'week-18', key: 'WEEK_18', slotKind: 'WEEK', weekNumber: 18, seriesGames: 1, label: null, isTestData: false });

function match(overrides: Pick<SportEventRoundMatchDto, 'id' | 'matchNumber'> & { home: string; away: string }): SportEventRoundMatchDto {
  return homeAwayMatchFixture({ sportEventId: 'evt-1', roundNumber: 1, slot: roundSlot(SlotKind.WEEK, null, 18), ...overrides });
}

const team = (id: string, name: string) => fieldEntryFixture({ id, participantId: `p-${id}`, participant: participantFixture({ id: `p-${id}`, name }) });

bindApiMocks({
  listEventSlotTiebreakers: listTiebreakersMock,
  chooseEventSlotTiebreakerGame: chooseMock,
  setEventSlotStatus: setStatusMock,
  getEventSlotBracketSeats: getSeatsMock,
  setEventSlotBracketSeats: setSeatsMock,
  getEventBracket: vi.fn(() => ({
    data: {
      matches: [
        match({ id: 'm-1', matchNumber: 1, home: 'owls', away: 'hawks' }),
        match({ id: 'm-2', matchNumber: 2, home: 'crows', away: 'doves' }),
      ],
    },
  })),
  listEventParticipants: vi.fn(() => ({ data: { participants: [team('owls', 'Owls'), team('hawks', 'Hawks'), team('crows', 'Crows'), team('doves', 'Doves')] } })),
});

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

afterEach(() => vi.clearAllMocks());

/** A slot with no bracket seats, as every slot but a seated postseason's answers. */
const NO_SEATS = { seasonSlotId: 'week-18', editable: false, groups: [], seats: [] };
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
  it('offers one Set action for each status the API allows, and none for a completed slot', () => {
    listTiebreakersMock.mockResolvedValue({ data: { slots: [tiebreaker()] } });
    const { unmount } = renderDialog({ ...WEEK, status: 'IN_PROGRESS', allowedStatusMoves: ['COMPLETED', 'CANCELLED'] });

    expect(screen.getByTestId(`${testId}-status-COMPLETED`)).toBeInTheDocument();
    expect(screen.getByTestId(`${testId}-status-CANCELLED`)).toBeInTheDocument();
    expect(screen.queryByTestId(`${testId}-status-IN_PROGRESS`)).not.toBeInTheDocument();
    unmount();

    renderDialog({ ...WEEK, status: 'COMPLETED', allowedStatusMoves: [], statusSetAt: '2027-01-11T12:00:00.000Z' });
    expect(screen.queryByTestId(`${testId}-status-COMPLETED`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`${testId}-status-set`)).toHaveTextContent('By a root admin');
  });

  it('completes the slot after the confirm, sending the status for the slot, and says its games set it while no one has', async () => {
    listTiebreakersMock.mockResolvedValue({ data: { slots: [tiebreaker()] } });
    setStatusMock.mockResolvedValue({ data: { event: {} } });
    renderDialog({ ...WEEK, status: 'IN_PROGRESS', allowedStatusMoves: ['COMPLETED', 'CANCELLED'] });

    expect(screen.getByTestId(`${testId}-status-set`)).toHaveTextContent('By its games');
    await userEvent.click(screen.getByTestId(`${testId}-status-COMPLETED`));
    expect(setStatusMock).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByTestId(`${testId}-status-confirm`));

    await waitFor(() => expect(setStatusMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'evt-1', seasonSlotId: WEEK.id }, body: { toStatus: 'COMPLETED' } })));
  });

  it('shows the API\'s refusal in the confirm and keeps it open', async () => {
    listTiebreakersMock.mockResolvedValue({ data: { slots: [tiebreaker()] } });
    setStatusMock.mockResolvedValue({ error: { error: { code: 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED', message: 'The slot cannot be set to that status from where it stands now. Reload to see its status.' } }, response: { status: 409 } });
    renderDialog({ ...WEEK, status: 'SCHEDULED', allowedStatusMoves: ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'] });

    await userEvent.click(screen.getByTestId(`${testId}-status-CANCELLED`));
    await userEvent.click(await screen.findByTestId(`${testId}-status-confirm`));

    expect(await screen.findByTestId(`${testId}-status-modal`)).toHaveTextContent('Reload to see its status');
    expect(mockLogger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'event.slot.status.set.failed' }), expect.any(String));
  });
});

describe('EventSlotDialog, a postseason slot\'s seeds', () => {
  const SEMIFINAL = seasonSlotFixture({ id: 'sf', key: 'SEMIFINAL', slotKind: 'SEMIFINAL', seriesGames: 7, label: null, isTestData: false });
  const seats = (editable: boolean) => ({
    seasonSlotId: 'sf',
    editable,
    groups: [{ id: 'west', name: 'West', choices: ['owls', 'hawks'] }],
    seats: [
      { id: 'seat-1', seedGroupId: 'west', seed: 1, matchNumber: 1, filled: true, sportEventParticipantId: 'owls' },
      { id: 'seat-2', seedGroupId: 'west', seed: 2, matchNumber: 1, filled: false, sportEventParticipantId: null },
    ],
  });

  it('says how many of the slot\'s seats are set, and leaves the Seeds fact out of a slot with none', async () => {
    getSeatsMock.mockImplementation(() => ({ data: { slot: seats(true) } }));
    listTiebreakersMock.mockImplementation(() => ({ data: { slots: [] } }));
    renderDialog(SEMIFINAL);
    expect(await screen.findByTestId(`${testId}-seeds`)).toHaveTextContent('1 of 2 set');
  });

  it('sets an empty seat to one of the teams its group allows, sending only the seat that changed', async () => {
    getSeatsMock.mockImplementation(() => ({ data: { slot: seats(true) } }));
    listTiebreakersMock.mockImplementation(() => ({ data: { slots: [] } }));
    setSeatsMock.mockImplementation(() => ({ data: { slot: seats(true) } }));
    renderDialog(SEMIFINAL);

    await userEvent.click(await screen.findByTestId(`${testId}-seeds-edit`));
    const seatsDialog = await screen.findByTestId('root-admin-event-slot-seats-dialog');
    const seat = within(seatsDialog).getByTestId('root-admin-event-slot-seats-dialog-seat-seat-2');
    expect(within(seat).getAllByRole('option').map((option) => option.textContent)).toEqual(['Empty', 'Owls', 'Hawks']);
    await userEvent.selectOptions(seat, 'hawks');
    await userEvent.click(within(seatsDialog).getByRole('button', { name: 'Save seeds' }));

    await waitFor(() => expect(setSeatsMock).toHaveBeenCalledTimes(1));
    expect(setSeatsMock.mock.calls[0]?.[0]).toMatchObject({ path: { eventId: 'evt-1', seasonSlotId: 'sf' }, body: { seats: [{ seatId: 'seat-2', sportEventParticipantId: 'hawks' }] } });
  });

  it('shows the API\'s refusal of the seeds and keeps the seats dialog open, and closes it on Cancel without saving', async () => {
    getSeatsMock.mockImplementation(() => ({ data: { slot: seats(true) } }));
    listTiebreakersMock.mockImplementation(() => ({ data: { slots: [] } }));
    setSeatsMock.mockImplementation(() => ({ error: { error: { code: 'BRACKET_SEAT_TEAM_TAKEN', message: 'That team already holds a seat.' } }, response: { status: 422 } }));
    renderDialog(SEMIFINAL);

    await userEvent.click(await screen.findByTestId(`${testId}-seeds-edit`));
    const seatsDialog = await screen.findByTestId('root-admin-event-slot-seats-dialog');
    await userEvent.selectOptions(within(seatsDialog).getByTestId('root-admin-event-slot-seats-dialog-seat-seat-2'), 'owls');
    await userEvent.click(within(seatsDialog).getByRole('button', { name: 'Save seeds' }));

    expect(await screen.findByTestId('root-admin-event-slot-seats-dialog')).toHaveTextContent('That team already holds another seat.');
    expect(mockLogger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'event.slot.seats.set.failed' }), expect.any(String));
    await userEvent.click(within(screen.getByTestId('root-admin-event-slot-seats-dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('root-admin-event-slot-seats-dialog')).not.toBeInTheDocument());
    expect(setSeatsMock).toHaveBeenCalledTimes(1);
  });

  it('offers only Empty for a seat whose group the API did not list, and names a choice outside the field by its row', async () => {
    const slot = seats(true);
    getSeatsMock.mockImplementation(() => ({ data: { slot: {
      ...slot,
      groups: [{ id: 'west', name: 'West', choices: ['owls', 'gone'] }],
      seats: [...slot.seats, { id: 'seat-3', seedGroupId: 'east', seed: 1, matchNumber: 2, filled: false, sportEventParticipantId: null }],
    } } }));
    listTiebreakersMock.mockImplementation(() => ({ data: { slots: [] } }));
    renderDialog(SEMIFINAL);

    await userEvent.click(await screen.findByTestId(`${testId}-seeds-edit`));
    const seatsDialog = await screen.findByTestId('root-admin-event-slot-seats-dialog');
    expect(within(within(seatsDialog).getByTestId('root-admin-event-slot-seats-dialog-seat-seat-3')).getAllByRole('option').map((option) => option.textContent)).toEqual(['Empty']);
    expect(within(within(seatsDialog).getByTestId('root-admin-event-slot-seats-dialog-seat-seat-2')).getAllByRole('option').map((option) => option.textContent)).toEqual(['Empty', 'Owls', 'gone']);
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
