import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TierSetKind } from '@poolmaster/contract';
import { bindApiMocks } from '@/test/msw-api';
import { Toaster } from '@/features/shared/ui';
import { EventFieldTab } from './event-field-tab';
import { EventTabOutlet } from './test/event-tab-outlet';
import {
  fieldEntryFixture,
  participantFixture,
  seasonSlotFixture,
  sportEventFixture,
  tierFixture,
  tierSetFixture,
  valuationFixture,
} from './sport-test-fixtures';

// plans/124 §6.3 — /manage/sports/golf/events/:eventId/field Field editor (pool-master-za4).

const {
  getEventMock,
  listEventParticipantsMock,
  listEventSlotParticipantsMock,
  listEventSlotTiersMock,
  listEventPlayerFieldMock,
  replaceEventSlotTierAssignmentsMock,
  updateEventParticipantsMock,
  refreshEventParticipantsMock,
  addEventParticipantsMock,
  listSportLeaguesMock,
  listEventFieldCandidatesMock,
  listEventParticipantStatusMovesMock,
  setEventParticipantStatusMock,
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
    listEventParticipantsMock: vi.fn(),
    listEventSlotParticipantsMock: vi.fn(),
    listEventSlotTiersMock: vi.fn(),
    listEventPlayerFieldMock: vi.fn(),
    replaceEventSlotTierAssignmentsMock: vi.fn(),
    updateEventParticipantsMock: vi.fn(),
    refreshEventParticipantsMock: vi.fn(),
    addEventParticipantsMock: vi.fn(),
    listSportLeaguesMock: vi.fn(),
    listEventFieldCandidatesMock: vi.fn(),
    listEventParticipantStatusMovesMock: vi.fn(),
    setEventParticipantStatusMock: vi.fn(),
    mockLogger: logger,
  };
});

bindApiMocks({
  getEvent: getEventMock,
  listEventParticipants: listEventParticipantsMock,
  listEventSlotParticipants: listEventSlotParticipantsMock,
  listEventSlotTiers: listEventSlotTiersMock,
  listEventPlayerField: listEventPlayerFieldMock,
  replaceEventSlotTierAssignments: replaceEventSlotTierAssignmentsMock,
  updateEventParticipants: updateEventParticipantsMock,
  refreshEventParticipants: refreshEventParticipantsMock,
  addEventParticipants: addEventParticipantsMock,
  listSportLeagues: listSportLeaguesMock,
  listEventFieldCandidates: listEventFieldCandidatesMock,
  listEventParticipantStatusMoves: listEventParticipantStatusMovesMock,
  setEventParticipantStatus: setEventParticipantStatusMock,
});

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

function tournament(overrides: Parameters<typeof sportEventFixture>[0] = {}) {
  return sportEventFixture({
    id: 'evt-1',
    name: 'The Open',
    venue: 'Royal Liverpool',
    location: 'Hoylake',
    startDate: '2026-07-16T08:00:00.000Z',
    endDate: '2026-07-19T20:00:00.000Z',
    status: 'SCHEDULED',
    tiersLocked: true,
    roundCount: 4,
    sportLeagueSeasonId: 'season-2026',
    championshipYear: 2026,
    sportLeagueId: 'league-1',
    autoLifecycleEnabled: true,
    participantCount: 2,
    tierCount: 6,
    adminCounts: { untieredParticipantCount: 0, unpricedParticipantCount: 0, emptyTierNumbers: [], contestCount: 0 },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });
}

// #236: a field row is the shared SportEventParticipant embedding its participant.
function fieldEntry({
  id = 'sep-rory',
  participantId = 'p-rory',
  name = 'Rory McIlroy',
  ranking = 2,
  affiliatedWithSportLeague = true,
  valuation = valuationFixture({ sportEventTierId: 'tier-1', tierAssignedSource: 'AUTO_ODDS', price: 9500, priceAssignedSource: 'AUTO_ODDS' }),
}: {
  id?: string;
  participantId?: string;
  name?: string;
  ranking?: number;
  affiliatedWithSportLeague?: boolean;
  valuation?: ReturnType<typeof valuationFixture> | null;
} = {}) {
  return fieldEntryFixture({
    id,
    participantId,
    participant: participantFixture({ id: participantId, name }),
    ranking,
    oddsToWin: 8.5,
    seedNumber: 2,
    valuation,
    affiliatedWithSportLeague,
  });
}

const TIERS = [tierFixture({ tierNumber: 1 }), tierFixture({ tierNumber: 2 })];

/** The API's answer for a row's status moves: what each status it may take will do (#3300). */
function statusMoves(sportEventParticipantId: string, toStatuses: readonly string[], contests = 3) {
  return {
    data: {
      sportEventParticipantId,
      moves: toStatuses.map((toStatus) => ({ toStatus, boardsShowingIt: { contests, leagues: contests === 0 ? 0 : 2 }, undoable: true })),
    },
  };
}

function seed(overrides: { tournament?: Parameters<typeof tournament>[0]; entries?: unknown[] } = {}) {
  listEventParticipantStatusMovesMock.mockImplementation(({ path }: { path: { sportEventParticipantId: string } }) =>
    Promise.resolve(statusMoves(path.sportEventParticipantId, ['WITHDRAWN', 'ELIMINATED', 'DISQUALIFIED'])));
  listEventPlayerFieldMock.mockResolvedValue({ data: { players: [] } });
  listEventSlotTiersMock.mockResolvedValue({ data: { tiers: TIERS } });
  getEventMock.mockResolvedValue({
    data: { event: tournament(overrides.tournament) },
  });
  listEventSlotParticipantsMock.mockResolvedValue({
    data: {
      participants: overrides.entries ?? [
        fieldEntry(),
        fieldEntry({
          id: 'sep-guest',
          participantId: 'p-guest',
          name: 'Sponsor Exemption',
          affiliatedWithSportLeague: false,
          ranking: 400,
        }),
      ],
    },
  });
}

function renderPage({ tab = 'field', isSynced = false }: { tab?: 'field'; isSynced?: boolean } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/manage/sports/golf/events/evt-1/${tab}`]}>
        <Routes>
          <Route element={<EventTabOutlet isSynced={isSynced} />} path="/manage/sports/:sport/events/:eventId">
            <Route element={<EventFieldTab />} path="field" />
          </Route>
        </Routes>
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('pool-master-za4 the Event page\'s Field tab', () => {
  afterEach(() => {
    vi.clearAllMocks();
    mockLogger.child.mockReturnValue(mockLogger);
  });

  it('pool-master-za4 renders the field grid, flags a guest, and shows seed + add actions', async () => {
    seed();
    renderPage();

    expect(await screen.findByText('Rory McIlroy')).toBeInTheDocument();
    const guestRow = screen.getByTestId('root-admin-event-field-row-sep-guest');
    expect(within(guestRow).getByText('Guest')).toBeInTheDocument();
    // Seeding a field from the league roster is gone: seeds come from the feed or the upload.
    expect(screen.queryByTestId('root-admin-event-field-seed')).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-event-field-add')).toBeInTheDocument();
  });

  it('offers no hand correction tools on a synced event (no add or load), only automatic tiers and prices', async () => {
    seed({ tournament: { status: 'DRAFT', tiersLocked: false } });
    renderPage({ isSynced: true });

    expect(await screen.findByText('Rory McIlroy')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-tier-auto-tiers')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-event-field-add')).not.toBeInTheDocument();
  });

  it('hides automatic tiers and prices once the event is released, since its tiers and prices are locked', async () => {
    seed({ tournament: { status: 'IN_PROGRESS' } });
    renderPage();

    expect(await screen.findByText('Rory McIlroy')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-tier-auto-tiers')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-tier-auto-prices')).not.toBeInTheDocument();
  });

  it('shows each row\'s tier, price and who set them, and the feed\'s last sighting only on a synced event', async () => {
    seed({
      entries: [
        fieldEntry(),
        fieldEntry({ id: 'sep-guest', participantId: 'p-guest', name: 'Sponsor Exemption', valuation: valuationFixture({ sportEventTierId: 'tier-2', tierAssignedSource: 'AUTO_ODDS', tierOverrideId: 'override-1', price: 500, priceAssignedSource: 'AUTO_ODDS' }) }),
        fieldEntry({ id: 'sep-new', participantId: 'p-new', name: 'Late Entry', valuation: null }),
      ],
    });
    renderPage();

    const rory = await screen.findByTestId('root-admin-event-field-row-sep-rory');
    expect(rory).toHaveTextContent('Tier 1');
    expect(rory).toHaveTextContent('Auto');
    expect(screen.getByTestId('root-admin-event-field-row-sep-guest')).toHaveTextContent('Manual');
    expect(screen.getByTestId('root-admin-event-field-row-sep-new')).not.toHaveTextContent(/Auto|Manual/);
    expect(screen.queryByRole('columnheader', { name: /Last in feed/ })).not.toBeInTheDocument();
  });

  it('opens a participant\'s details and its tier and price from the row\'s ⤢', async () => {
    seed();
    renderPage();

    const row = await screen.findByTestId('root-admin-event-field-row-sep-rory');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));

    const dialog = await screen.findByTestId('root-admin-event-participant-dialog');
    expect(within(dialog).getByTestId('root-admin-event-participant-dialog-rank')).toHaveTextContent('2');
    expect(within(dialog).getByTestId('root-admin-event-participant-dialog-tier')).toHaveTextContent('Tier 1');
    expect(within(dialog).getByTestId('root-admin-event-participant-dialog-price')).toHaveTextContent('9500');
    expect(within(dialog).getByTestId('root-admin-event-participant-dialog-set-by')).toHaveTextContent('Auto');
  });

  it('offers one button for each status the API says the participant may move to, and no other', async () => {
    seed();
    listEventParticipantStatusMovesMock.mockResolvedValue(statusMoves('sep-rory', ['WITHDRAWN']));
    renderPage();

    const row = await screen.findByTestId('root-admin-event-field-row-sep-rory');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));

    expect(await screen.findByTestId('root-admin-event-participant-dialog-status-WITHDRAWN')).toHaveTextContent('Withdraw…');
    expect(screen.queryByTestId('root-admin-event-participant-dialog-status-ELIMINATED')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-event-participant-dialog-status-ACTIVE')).not.toBeInTheDocument();
  });

  it('says why there are no status buttons when the moves cannot be read, and offers none', async () => {
    seed();
    listEventParticipantStatusMovesMock.mockResolvedValue({ error: { error: { code: 'EVENT_PARTICIPANT_NOT_FOUND', message: 'The read failed.' } } });
    renderPage();

    const row = await screen.findByTestId('root-admin-event-field-row-sep-rory');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));

    expect(await screen.findByTestId('root-admin-event-participant-dialog-status-moves-error')).toHaveTextContent('They are not on this event\'s field.');
    expect(screen.queryByTestId('root-admin-event-participant-dialog-status-WITHDRAWN')).not.toBeInTheDocument();
  });

  it('withdraws a participant behind a confirmation that says first which contests\' leaderboards show the new status, sending the status to its own route', async () => {
    seed();
    setEventParticipantStatusMock.mockResolvedValue({ data: { sportEventParticipantId: 'sep-rory', consequence: null } });
    renderPage();

    const row = await screen.findByTestId('root-admin-event-field-row-sep-rory');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));
    await userEvent.click(await screen.findByTestId('root-admin-event-participant-dialog-status-WITHDRAWN'));
    expect(setEventParticipantStatusMock).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('root-admin-event-participant-dialog-status-consequence')).toHaveTextContent(
      'It is marked withdrawn and leaves the field. The leaderboards of 3 contests in 2 leagues show the new status. This can be undone.',
    ));
    await waitFor(() => expect(screen.getByTestId('root-admin-event-participant-dialog-status-confirm')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-event-participant-dialog-status-confirm'));

    await waitFor(() => expect(setEventParticipantStatusMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { eventId: 'evt-1', sportEventParticipantId: 'sep-rory' },
      body: { toStatus: 'WITHDRAWN', note: null },
    })));
    expect(updateEventParticipantsMock).not.toHaveBeenCalled();
  });

  it('asks why before a status move on an event that is not a test event, even one no feed syncs, and sends the note with the move', async () => {
    seed({ tournament: { isTestData: false } });
    setEventParticipantStatusMock.mockResolvedValue({ data: { sportEventParticipantId: 'sep-rory', consequence: null } });
    renderPage();

    const row = await screen.findByTestId('root-admin-event-field-row-sep-rory');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));
    await userEvent.click(await screen.findByTestId('root-admin-event-participant-dialog-status-WITHDRAWN'));
    await waitFor(() => expect(screen.getByTestId('root-admin-event-participant-dialog-status-consequence')).toHaveTextContent('withdrawn'));
    expect(screen.getByTestId('root-admin-event-participant-dialog-status-confirm')).toBeDisabled();
    await userEvent.type(screen.getByTestId('root-admin-event-participant-dialog-status-note'), 'He withdrew on the tee.');
    await waitFor(() => expect(screen.getByTestId('root-admin-event-participant-dialog-status-confirm')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-event-participant-dialog-status-confirm'));

    await waitFor(() => expect(setEventParticipantStatusMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { eventId: 'evt-1', sportEventParticipantId: 'sep-rory' },
      body: { toStatus: 'WITHDRAWN', note: 'He withdrew on the tee.' },
    })));
  });

  it('reads the moves again when the confirm opens, so it says what the move does now', async () => {
    seed();
    renderPage();

    const row = await screen.findByTestId('root-admin-event-field-row-sep-rory');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));
    await screen.findByTestId('root-admin-event-participant-dialog-status-WITHDRAWN');
    const readsBefore = listEventParticipantStatusMovesMock.mock.calls.length;
    listEventParticipantStatusMovesMock.mockResolvedValue(statusMoves('sep-rory', ['WITHDRAWN'], 0));
    await userEvent.click(screen.getByTestId('root-admin-event-participant-dialog-status-WITHDRAWN'));

    await waitFor(() => expect(screen.getByTestId('root-admin-event-participant-dialog-status-consequence')).toHaveTextContent('No contest has a leaderboard that shows it.'));
    expect(listEventParticipantStatusMovesMock.mock.calls.length).toBe(readsBefore + 1);
  });

  it('keeps the confirm disabled with the reason when the moves cannot be read again', async () => {
    seed();
    renderPage();

    const row = await screen.findByTestId('root-admin-event-field-row-sep-rory');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));
    await screen.findByTestId('root-admin-event-participant-dialog-status-WITHDRAWN');
    listEventParticipantStatusMovesMock.mockResolvedValue({ error: { error: { code: 'EVENT_PARTICIPANT_NOT_FOUND', message: 'The read failed.' } } });
    await userEvent.click(screen.getByTestId('root-admin-event-participant-dialog-status-WITHDRAWN'));

    await waitFor(() => expect(screen.getByTestId('root-admin-event-participant-dialog-status-consequence')).toHaveTextContent('They are not on this event\'s field.'));
    expect(screen.getByTestId('root-admin-event-participant-dialog-status-confirm')).toBeDisabled();
  });

  it('keeps the confirm disabled when the re-read no longer offers the move', async () => {
    seed();
    renderPage();

    const row = await screen.findByTestId('root-admin-event-field-row-sep-rory');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));
    await screen.findByTestId('root-admin-event-participant-dialog-status-WITHDRAWN');
    listEventParticipantStatusMovesMock.mockResolvedValue(statusMoves('sep-rory', ['ACTIVE']));
    await userEvent.click(screen.getByTestId('root-admin-event-participant-dialog-status-WITHDRAWN'));

    await waitFor(() => expect(screen.getByTestId('root-admin-event-participant-dialog-status-consequence')).toHaveTextContent('can no longer take this status'));
    expect(screen.getByTestId('root-admin-event-participant-dialog-status-confirm')).toBeDisabled();
  });

  it('moves a participant to another tier, and its corrected price, in one field patch so the save stands or falls whole', async () => {
    seed({
      entries: [
        fieldEntry(),
        fieldEntry({ id: 'sep-two', participantId: 'p-two', name: 'Second Tier', valuation: valuationFixture({ sportEventTierId: 'tier-2' }) }),
      ],
      tournament: { status: 'DRAFT', tiersLocked: false },
    });
    updateEventParticipantsMock.mockResolvedValue({ data: { participants: [fieldEntry()] } });
    renderPage();

    const row = await screen.findByTestId('root-admin-event-field-row-sep-rory');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));
    await userEvent.click(await screen.findByTestId('root-admin-event-participant-dialog-edit'));
    await userEvent.selectOptions(screen.getByTestId('root-admin-event-participant-dialog-edit-tier'), 'TIER_2');
    const price = screen.getByTestId('root-admin-event-participant-dialog-edit-price');
    await userEvent.clear(price);
    await userEvent.type(price, '8000');
    await userEvent.click(screen.getByTestId('root-admin-event-participant-dialog-save'));

    await waitFor(() => expect(updateEventParticipantsMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { eventId: 'evt-1' },
      body: { participants: [{ sportEventParticipantId: 'sep-rory', price: 8000, tierKey: 'TIER_2' }], note: null },
    })));
    expect(updateEventParticipantsMock).toHaveBeenCalledTimes(1);
    expect(replaceEventSlotTierAssignmentsMock).not.toHaveBeenCalled();
  });

  it('shows the field in one grid, with no Teams and Players tabs, when the event has no player rows', async () => {
    seed();
    renderPage();

    expect(await screen.findByText('Rory McIlroy')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-event-field-players-tab')).not.toBeInTheDocument();
  });

  it('splits the field into Teams and Players when it has player rows, listing each player\'s team and position and filtering by team', async () => {
    seed();
    listEventPlayerFieldMock.mockResolvedValue({
      data: {
        players: [
          { sportEventParticipantId: 'sep-p1', participantId: 'p-p1', name: 'Pat Passer', status: 'ACTIVE', teamSportEventParticipantId: 'sep-1', teamName: 'Chiefs', positionCode: 'QB', tierNumber: null },
          { sportEventParticipantId: 'sep-p2', participantId: 'p-p2', name: 'Rex Runner', status: 'ACTIVE', teamSportEventParticipantId: 'sep-guest', teamName: 'Eagles', positionCode: 'RB', tierNumber: null },
          { sportEventParticipantId: 'sep-p3', participantId: 'p-p3', name: 'Cut Player', status: 'WITHDRAWN', teamSportEventParticipantId: 'sep-1', teamName: 'Chiefs', positionCode: null, tierNumber: null },
        ],
      },
    });
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText('Rory McIlroy')).toBeInTheDocument();
    await user.click(screen.getByTestId('root-admin-event-field-players-tab'));

    const players = await screen.findByTestId('root-admin-event-player-field');
    expect(within(players).getByText('Players (2)')).toBeInTheDocument();
    const passer = screen.getByTestId('root-admin-event-player-field-row-sep-p1');
    expect(within(passer).getByText('Chiefs')).toBeInTheDocument();
    expect(within(passer).getByText('QB')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-event-player-field-row-sep-p3')).getByText('Withdrawn')).toBeInTheDocument();

    await user.click(screen.getByTestId('data-grid-filter-teamName'));
    await user.click(screen.getByTestId('data-grid-filter-teamName-all'));
    await user.click(screen.getByTestId('data-grid-filter-teamName-option-Eagles'));
    await user.click(screen.getByTestId('data-grid-filter-teamName-apply'));

    expect(screen.getByTestId('root-admin-event-player-field-row-sep-p2')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-event-player-field-row-sep-p1')).not.toBeInTheDocument();
  });

  it('shows a participant\'s odds but never offers them for editing, since odds come only from the feed', async () => {
    seed();
    renderPage();

    const row = await screen.findByTestId('root-admin-event-field-row-sep-rory');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));
    expect(await screen.findByTestId('root-admin-event-participant-dialog-odds')).toHaveTextContent('8.5');
    await userEvent.click(screen.getByTestId('root-admin-event-participant-dialog-edit'));

    expect(screen.getByTestId('root-admin-event-participant-dialog-edit-rank')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-event-participant-dialog-edit-odds')).not.toBeInTheDocument();
  });

  it('corrects only tier and price on a synced event, whose feed sets rank, odds and seed', async () => {
    seed({ tournament: { status: 'DRAFT', tiersLocked: false } });
    renderPage({ isSynced: true });

    const row = await screen.findByTestId('root-admin-event-field-row-sep-rory');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));
    await userEvent.click(await screen.findByTestId('root-admin-event-participant-dialog-edit'));

    expect(screen.getByTestId('root-admin-event-participant-dialog-edit-tier')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-event-participant-dialog-edit-odds')).not.toBeInTheDocument();
  });

  it('offers no Edit on a released synced event, where nothing the dialog corrects is open, but still offers the API\'s status moves', async () => {
    seed({ tournament: { status: 'IN_PROGRESS', isTestData: false } });
    renderPage({ isSynced: true });

    const row = await screen.findByTestId('root-admin-event-field-row-sep-rory');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));

    expect(await screen.findByTestId('root-admin-event-participant-dialog-status-WITHDRAWN')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-event-participant-dialog-edit')).not.toBeInTheDocument();
  });

  it('names a guest as such and shows an untiered, unpriced, unseeded and unranked participant\'s values as not set', async () => {
    const guest = fieldEntryFixture({
      id: 'sep-guest',
      participantId: 'p-guest',
      participant: participantFixture({ id: 'p-guest', name: 'Sponsor Exemption', abbreviation: 'SPX', nationality: 'ITA' }),
      ranking: null,
      seedNumber: null,
      oddsToWin: null,
      valuation: null,
      affiliatedWithSportLeague: false,
    });
    seed({ entries: [guest], tournament: { status: 'DRAFT', tiersLocked: false } });
    renderPage();

    const row = await screen.findByTestId('root-admin-event-field-row-sep-guest');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));
    const dialog = await screen.findByTestId('root-admin-event-participant-dialog');
    expect(within(dialog).getByTestId('root-admin-event-participant-dialog-participant')).toHaveTextContent('Sponsor Exemption (guest)');
    expect(within(dialog).getByText('SPX')).toBeInTheDocument();
    expect(within(dialog).getByText('ITA')).toBeInTheDocument();
    expect(within(dialog).getByTestId('root-admin-event-participant-dialog-seed')).toHaveTextContent('Not set');
    expect(within(dialog).getByTestId('root-admin-event-participant-dialog-rank')).toHaveTextContent('Not set');
    expect(within(dialog).getByTestId('root-admin-event-participant-dialog-tier')).toHaveTextContent('Untiered');
    expect(within(dialog).getByTestId('root-admin-event-participant-dialog-price')).toHaveTextContent('Not set');
    expect(within(dialog).getByTestId('root-admin-event-participant-dialog-set-by')).toHaveTextContent('Not set');

    await userEvent.click(within(dialog).getByTestId('root-admin-event-participant-dialog-edit'));
    expect(within(screen.getByTestId('root-admin-event-participant-dialog-edit-tier')).getByRole('option', { name: 'Untiered' })).toBeInTheDocument();
  });

  it('shows a synced participant the feed has never listed with no feed id and never seen', async () => {
    seed();
    renderPage({ isSynced: true });

    const row = await screen.findByTestId('root-admin-event-field-row-sep-rory');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));
    expect(await screen.findByTestId('root-admin-event-participant-dialog-feed-id')).toHaveTextContent('None');
    expect(screen.getByTestId('root-admin-event-participant-dialog-last-in-feed')).toHaveTextContent('Never');
  });

  it('returns a withdrawn participant to the field behind a confirmation, sending that it is active', async () => {
    const withdrawn = fieldEntryFixture({
      id: 'sep-out',
      participantId: 'p-out',
      participant: participantFixture({ id: 'p-out', name: 'Withdrawn Golfer' }),
      status: 'WITHDRAWN',
    });
    seed({ entries: [withdrawn] });
    listEventParticipantStatusMovesMock.mockResolvedValue(statusMoves('sep-out', ['ACTIVE', 'ELIMINATED', 'DISQUALIFIED']));
    setEventParticipantStatusMock.mockResolvedValue({ data: { sportEventParticipantId: 'sep-out', consequence: null } });
    renderPage();

    const row = await screen.findByTestId('root-admin-event-field-row-sep-out');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));
    expect(await screen.findByTestId('root-admin-event-participant-dialog-in-field')).toHaveTextContent('Withdrawn');
    const returnButton = await screen.findByTestId('root-admin-event-participant-dialog-status-ACTIVE');
    expect(returnButton).toHaveTextContent('Return to field');
    await userEvent.click(returnButton);
    await waitFor(() => expect(screen.getByTestId('root-admin-event-participant-dialog-status-modal')).toHaveTextContent('It rejoins the field.'));
    await waitFor(() => expect(screen.getByTestId('root-admin-event-participant-dialog-status-confirm')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-event-participant-dialog-status-confirm'));

    await waitFor(() => expect(setEventParticipantStatusMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { eventId: 'evt-1', sportEventParticipantId: 'sep-out' },
      body: { toStatus: 'ACTIVE', note: null },
    })));
  });

  it('keeps the withdrawal confirmation open with the server\'s reason when the withdrawal is refused', async () => {
    seed();
    setEventParticipantStatusMock.mockResolvedValue({ error: { error: { code: 'EVENT_PARTICIPANT_NOT_FOUND', message: 'The participant is not in this event.' } } });
    renderPage();

    const row = await screen.findByTestId('root-admin-event-field-row-sep-rory');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));
    await userEvent.click(await screen.findByTestId('root-admin-event-participant-dialog-status-WITHDRAWN'));
    await waitFor(() => expect(screen.getByTestId('root-admin-event-participant-dialog-status-confirm')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-event-participant-dialog-status-confirm'));

    expect(await screen.findByTestId('root-admin-event-participant-dialog-status-modal-error')).toBeInTheDocument();
    expect(mockLogger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'event.participant.status.set.failed' }), expect.any(String));
  });

  it('logs a refused correction and keeps the dialog in edit', async () => {
    seed({ tournament: { status: 'DRAFT', tiersLocked: false } });
    updateEventParticipantsMock.mockResolvedValue({ error: { error: { code: 'SPORT_EVENT_TIERS_LOCKED', message: 'The field is locked.' } } });
    renderPage();

    const row = await screen.findByTestId('root-admin-event-field-row-sep-rory');
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));
    await userEvent.click(await screen.findByTestId('root-admin-event-participant-dialog-edit'));
    const rank = screen.getByTestId('root-admin-event-participant-dialog-edit-rank');
    await userEvent.clear(rank);
    await userEvent.type(rank, '7');
    await userEvent.click(screen.getByTestId('root-admin-event-participant-dialog-save'));

    await waitFor(() => expect(mockLogger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'event.participant.save.failed' }), expect.any(String)));
    expect(screen.getByTestId('root-admin-event-participant-dialog-save')).toBeInTheDocument();
  });

  it('shows each player\'s tier in a slot\'s player set, picking among the slots a Clutch Card can start at, and keeps the team slot picker to the team sets', async () => {
    seed({
      tournament: {
        slots: [seasonSlotFixture({ id: 'slot-1', label: 'QA 1' }), seasonSlotFixture({ id: 'slot-2', label: 'QA 2' })],
        tierSets: [
          tierSetFixture({ seasonSlotId: 'slot-1', isTierSetSlot: true }),
          tierSetFixture({ seasonSlotId: 'slot-1', setKind: TierSetKind.PLAYER, isTierSetSlot: false, tiersLocked: true }),
          tierSetFixture({ seasonSlotId: 'slot-2', setKind: TierSetKind.PLAYER, isTierSetSlot: false, tiersLocked: true }),
        ],
      },
    });
    listEventPlayerFieldMock.mockImplementation(({ query }: { query: { seasonSlotId?: string } }) => Promise.resolve({
      data: {
        players: [{
          sportEventParticipantId: 'sep-p1', participantId: 'p-p1', name: 'Pat Passer', status: 'ACTIVE', teamSportEventParticipantId: 'sep-1', teamName: 'Chiefs', positionCode: 'QB',
          tierNumber: query.seasonSlotId === 'slot-2' ? 3 : 1,
        }],
      },
    }));
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText('Rory McIlroy')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-event-field-slot')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('root-admin-event-field-players-tab'));

    expect(screen.getByTestId('root-admin-event-field-player-slot')).toHaveValue('slot-1');
    expect(within(await screen.findByTestId('root-admin-event-player-field-row-sep-p1')).getByText('Tier 1')).toBeInTheDocument();

    await user.selectOptions(screen.getByTestId('root-admin-event-field-player-slot'), 'slot-2');

    await waitFor(() => expect(within(screen.getByTestId('root-admin-event-player-field-row-sep-p1')).getByText('Tier 3')).toBeInTheDocument());
    expect(listEventPlayerFieldMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'evt-1' }, query: { seasonSlotId: 'slot-2' } }));
  });

  it('picks the slot whose tiers and prices the grid shows, the tier-set slot first, offering automatic tiers only while that slot\'s set is open and hand tiers only on the tier-set slot', async () => {
    seed({
      tournament: {
        status: 'IN_PROGRESS',
        tiersLocked: true,
        slots: [seasonSlotFixture({ id: 'slot-1', label: 'QA 1' }), seasonSlotFixture({ id: 'slot-2', label: 'QA 2' })],
        tierSets: [
          tierSetFixture({ seasonSlotId: 'slot-1', isTierSetSlot: true, tiersLocked: true }),
          tierSetFixture({ seasonSlotId: 'slot-2', isTierSetSlot: false, tiersLocked: false }),
        ],
      },
    });
    listEventSlotParticipantsMock.mockImplementation(({ path }: { path: { seasonSlotId: string } }) => Promise.resolve({
      data: { participants: path.seasonSlotId === 'slot-2' ? [fieldEntry({ id: 'sep-late', participantId: 'p-late', name: 'Late Entry' })] : [fieldEntry()] },
    }));
    renderPage();

    expect(await screen.findByText('Rory McIlroy')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-event-field-slot')).toHaveValue('slot-1');
    expect(screen.queryByTestId('root-admin-tier-auto-tiers')).not.toBeInTheDocument();

    await userEvent.selectOptions(screen.getByTestId('root-admin-event-field-slot'), 'slot-2');

    expect(await screen.findByText('Late Entry')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-tier-auto-tiers')).toBeInTheDocument();
    expect(listEventSlotTiersMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'evt-1', seasonSlotId: 'slot-2' } }));
    await userEvent.click(within(screen.getByTestId('root-admin-event-field-row-sep-late')).getByRole('button', { name: /Open details/ }));
    await userEvent.click(await screen.findByTestId('root-admin-event-participant-dialog-edit'));
    expect(screen.getByTestId('root-admin-event-participant-dialog-edit-rank')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-event-participant-dialog-edit-tier')).not.toBeInTheDocument();
  });

  it('shows no slot picker on an event with one tier set', async () => {
    seed();
    renderPage();

    expect(await screen.findByText('Rory McIlroy')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-event-field-slot')).not.toBeInTheDocument();
  });

  it('reads the event\'s own field, with no tiers, while the sync has placed it in no slot', async () => {
    seed({ tournament: { slots: [], tierSets: [] } });
    listEventParticipantsMock.mockResolvedValue({ data: { participants: [fieldEntry({ valuation: null })] } });
    renderPage();

    expect(await screen.findByText('Rory McIlroy')).toBeInTheDocument();
    expect(listEventParticipantsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'evt-1' } }));
    expect(listEventSlotParticipantsMock).not.toHaveBeenCalled();
    expect(listEventSlotTiersMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('root-admin-tier-auto-tiers')).not.toBeInTheDocument();
  });

  it('pool-master-za4 adds participants the API offers for the event\'s field', async () => {
    seed();
    listEventFieldCandidatesMock.mockResolvedValue({
      data: {
        participants: [
          participantFixture({ id: 'p-jon', name: 'Jon Rahm', ranking: 3 }),
        ],
      },
    });
    addEventParticipantsMock.mockResolvedValue({
      data: { added: 1, skipped: 0, total: 1 },
    });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-event-field-add'));

    expect(await screen.findByTestId('root-admin-event-field-add-candidate-p-jon')).toHaveTextContent('Ranking 3');
    expect(listEventFieldCandidatesMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'evt-1' } }));

    await userEvent.click(screen.getByTestId('root-admin-event-field-add-candidate-p-jon'));
    await userEvent.click(screen.getByTestId('root-admin-event-field-add-modal-apply'));

    await waitFor(() =>
      expect(addEventParticipantsMock).toHaveBeenCalledWith(
        expect.objectContaining({
          path: { eventId: 'evt-1' },
          body: { participantIds: ['p-jon'] },
        }),
      ),
    );
    // A save closes the picker and says what was added.
    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Added 1 golfer to the field');
    expect(screen.queryByTestId('root-admin-event-field-add-modal')).not.toBeInTheDocument();
  });
});

describe('Field editor header actions: refusals, singular counts and closing dialogs', () => {
  afterEach(() => {
    vi.clearAllMocks();
    mockLogger.child.mockReturnValue(mockLogger);
  });

  function refusal(code: string, message: string, status = 422) {
    return { error: { error: { code, message } }, response: { status } };
  }

  describe('add more participants', () => {
    function rosterOf(...golfers: Array<{ id: string; name: string }>) {
      return {
        data: {
          participants: golfers.map((golfer, index) =>
            participantFixture({ id: golfer.id, name: golfer.name, ranking: index + 1 }),
          ),
        },
      };
    }

    async function openAddModal() {
      await userEvent.click(await screen.findByTestId('root-admin-event-field-add'));
      return screen.findByTestId('root-admin-event-field-add-modal');
    }

    it('selects every offered golfer with select-all, clears them again, and reports a plural add with skips', async () => {
      seed();
      listEventFieldCandidatesMock.mockResolvedValue(
        rosterOf({ id: 'p-jon', name: 'Jon Rahm' }, { id: 'p-cam', name: 'Cameron Smith' }),
      );
      addEventParticipantsMock.mockResolvedValue({ data: { added: 2, skipped: 1, total: 3 } });
      renderPage();

      await openAddModal();
      await screen.findByTestId('root-admin-event-field-add-candidate-p-jon');

      await userEvent.click(screen.getByTestId('root-admin-event-field-add-roster-select-all'));
      expect(screen.getByTestId('root-admin-event-field-add-modal-apply')).toHaveTextContent('Add selected (2)');
      await userEvent.click(screen.getByTestId('root-admin-event-field-add-roster-select-all'));
      expect(screen.getByTestId('root-admin-event-field-add-modal-apply')).toHaveTextContent('Add selected (0)');
      expect(screen.getByTestId('root-admin-event-field-add-modal-apply')).toBeDisabled();

      await userEvent.click(screen.getByTestId('root-admin-event-field-add-roster-select-all'));
      await userEvent.click(screen.getByTestId('root-admin-event-field-add-modal-apply'));

      await waitFor(() => expect(addEventParticipantsMock).toHaveBeenCalledTimes(1));
      expect(addEventParticipantsMock.mock.calls[0][0]).toHaveProperty('body.participantIds', ['p-jon', 'p-cam']);
      const toast = await screen.findByTestId('app-toast');
      expect(toast).toHaveTextContent('Added 2 golfers to the field');
      expect(toast).toHaveTextContent('1 were already in it.');
      expect(screen.queryByTestId('root-admin-event-field-add-modal')).not.toBeInTheDocument();
    });

    it('unticks a golfer that was ticked, so it is not added', async () => {
      seed();
      listEventFieldCandidatesMock.mockResolvedValue(rosterOf({ id: 'p-jon', name: 'Jon Rahm' }));
      renderPage();

      await openAddModal();
      const select = await screen.findByTestId('root-admin-event-field-add-candidate-p-jon');
      await userEvent.click(select);
      expect(screen.getByTestId('root-admin-event-field-add-modal-apply')).toHaveTextContent('Add selected (1)');
      await userEvent.click(select);

      expect(screen.getByTestId('root-admin-event-field-add-modal-apply')).toHaveTextContent('Add selected (0)');
      expect(screen.getByTestId('root-admin-event-field-add-modal-apply')).toBeDisabled();
    });

    it('says every active golfer is already in the field when the API offers no one', async () => {
      seed();
      listEventFieldCandidatesMock.mockResolvedValue(rosterOf());
      renderPage();

      await openAddModal();

      expect(await screen.findByText('Every active golfer in this tour is already in the field.')).toBeInTheDocument();
    });

    it('shows the server\'s reason when who can join the field cannot be loaded', async () => {
      seed();
      listEventFieldCandidatesMock.mockResolvedValue(
        refusal('EVENT_NOT_FOUND', 'Sport event evt-1 was not found.', 404),
      );
      renderPage();

      await openAddModal();

      expect(await screen.findByText(/not found/i)).toBeInTheDocument();
    });

    it('narrows the roster to the typed name, and says no new golfers matched when none does', async () => {
      seed();
      listEventFieldCandidatesMock.mockResolvedValue(
        rosterOf({ id: 'p-jon', name: 'Jon Rahm' }, { id: 'p-cam', name: 'Cameron Smith' }),
      );
      renderPage();

      await openAddModal();
      await screen.findByTestId('root-admin-event-field-add-candidate-p-jon');
      fireEvent.change(screen.getByTestId('root-admin-event-field-add-search'), { target: { value: 'cam' } });

      expect(await screen.findByTestId('root-admin-event-field-add-candidate-p-cam')).toBeInTheDocument();
      expect(screen.queryByTestId('root-admin-event-field-add-candidate-p-jon')).not.toBeInTheDocument();
      expect(screen.getByTestId('root-admin-event-field-add-roster-select-all')).toHaveTextContent('Select all 1');

      fireEvent.change(screen.getByTestId('root-admin-event-field-add-search'), { target: { value: 'Nobody' } });
      expect(await screen.findByText('No new golfers matched that search.')).toBeInTheDocument();
    });

    it('shows the server\'s reason and keeps the selection when adding golfers is refused', async () => {
      seed();
      listEventFieldCandidatesMock.mockResolvedValue(rosterOf({ id: 'p-jon', name: 'Jon Rahm' }));
      addEventParticipantsMock.mockResolvedValue(
        refusal('SPORT_EVENT_NOT_DRAFT', 'The field is locked for this tournament.', 409),
      );
      renderPage();

      await openAddModal();
      await userEvent.click(await screen.findByTestId('root-admin-event-field-add-candidate-p-jon'));
      await userEvent.click(screen.getByTestId('root-admin-event-field-add-modal-apply'));

      expect(await screen.findByText('This event has already been released.')).toBeInTheDocument();
      expect(screen.getByTestId('root-admin-event-field-add-modal-apply')).toHaveTextContent('Add selected (1)');
      expect(screen.queryByTestId('app-toast')).not.toBeInTheDocument();
    });

    it('closes the add dialog from its close button without adding anyone', async () => {
      seed();
      listEventFieldCandidatesMock.mockResolvedValue(rosterOf());
      renderPage();

      const modal = await openAddModal();
      await userEvent.click(within(modal).getByRole('button', { name: /^Close / }));

      await waitFor(() =>
        expect(screen.queryByTestId('root-admin-event-field-add-modal')).not.toBeInTheDocument(),
      );
      expect(addEventParticipantsMock).not.toHaveBeenCalled();
    });
  });
});
