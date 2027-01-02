import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderSyncFindingDto, SeasonSlotGamesDto, SportLeagueSeasonDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { LeagueStructureSeasonSlotsSection } from './league-structure-seasons-section';

// Confirming a bowl or title-game slot's feed games from the Structure tab (#2375).

const { getGamesMock, setGamesMock } = vi.hoisted(() => ({ getGamesMock: vi.fn(), setGamesMock: vi.fn() }));
bindApiMocks({ getSeasonSlotGames: getGamesMock, setSeasonSlotGames: setGamesMock });

const DIALOG = 'root-admin-season-slot-games-dialog';
const BOWL_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';

type Slot = SportLeagueSeasonDto['phases'][number]['competitions'][number]['slots'][number];

function slot(id: string, overrides: Partial<Slot> = {}): Slot {
  return {
    id, slotDefinitionId: `def-${id}`, key: 'ROSE_BOWL', slotKind: 'TOURNAMENT', weekNumber: null, name: 'Rose Bowl',
    startsAt: null, endsAt: null, status: 'SCHEDULED', statusSetAt: null, allowedStatusMoves: [], seriesFormat: 'SINGLE_GAME', seriesGames: 1, pairing: 'FIXED',
    isTestData: false, label: null, window: null, sportEventId: null, placedByWindow: false, placedByConfirmedGames: true, windowRefusal: null, needsDates: false, bracketSeatCount: 0, event: null, openFindingCount: 0, ...overrides,
  };
}

function seasonWith(slots: Slot[]): SportLeagueSeasonDto {
  return {
    id: 's2026', name: '2026', championshipYear: 2026, startsAt: '2026-01-01T00:00:00.000Z', endsAt: '2026-12-31T23:59:59.999Z',
    isCurrent: true, providerMappings: [], slotsNeedingDates: 0, scheduleState: null,
    phases: [{ id: 'p-post', phase: 'POSTSEASON', isSynced: true, status: 'SCHEDULED', isOver: false, competitions: [{
      id: 'sc-bowls', sportLeagueCompetitionId: 'c-bowls', code: 'BOWLS', orderIndex: 1, status: 'SCHEDULED', championParticipantId: null, championName: null, slots, slotsNeedingDates: 0,
    }] }],
  };
}

const UNPLACED: ProviderSyncFindingDto = {
  id: 'finding-1', kind: 'GAMES_UNPLACED', severity: 'WARNING', status: 'OPEN',
  sportLeague: { id: 'league-1', name: 'NCAAF', sport: 'FOOTBALL', sportUrlSegment: 'football' }, sportEvent: null, sportLeagueSeason: null, match: null, provider: { id: 'provider-1', name: 'BALLDONTLIE' },
  providerValue: '2026', providerValueName: null, providerSeasonPlace: null, syncKind: null, participant: null, seasonSlot: null, cup: null, competition: null, adminOverride: null, reason: null, reasonCount: null, waiveNote: null,
  firstSeenAt: '2026-12-01T12:00:00.000Z', lastSeenAt: '2026-12-03T12:00:00.000Z', seenCount: 3,
  statusChangedAt: '2026-12-01T12:00:00.000Z', statusChangedBy: null, needsAction: true, actions: ['RESOLVE', 'WAIVE'], kickoffGame: null, slotStart: null, resettleQueuedAt: null,
};

function games(overrides: Partial<SeasonSlotGamesDto> = {}): SeasonSlotGamesDto {
  return {
    seasonSlotId: BOWL_ID, confirmable: true, editable: true, windowStartsAt: '2026-12-31T00:00:00.000Z', windowEndsAt: '2027-01-02T00:00:00.000Z',
    games: [
      { gameId: 'g-rose', startsAt: '2027-01-01T21:00:00.000Z', teams: [{ feedId: 't-1', name: 'Owls' }, { feedId: 't-2', name: null }], seasonSlotId: BOWL_ID, proposed: true },
      { gameId: 'g-sugar', startsAt: '2027-01-01T01:00:00.000Z', teams: [{ feedId: 't-3', name: 'Hawks' }, { feedId: 't-4', name: 'Bears' }], seasonSlotId: OTHER_ID, proposed: false },
      { gameId: 'g-free', startsAt: '2026-12-20T18:00:00.000Z', teams: [{ feedId: 't-5', name: 'Wolves' }, { feedId: 't-6', name: 'Foxes' }], seasonSlotId: null, proposed: false },
    ],
    findings: [],
    ...overrides,
  };
}

function renderSection(slots: Slot[]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter><LeagueStructureSeasonSlotsSection seasons={[seasonWith(slots)]} sportLeagueId="league-1" timeZone="America/New_York" /></MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openGames(slotId = BOWL_ID) {
  await userEvent.click(screen.getByTestId(`root-admin-league-structure-season-slot-${slotId}-games`));
  return screen.findByTestId(DIALOG);
}

beforeEach(() => {
  getGamesMock.mockReset();
  setGamesMock.mockReset();
});

describe('A Season slot\'s confirmed games', () => {
  it('offers Games only on a slot its provider places by confirmed games, not on a week or a seeded round', () => {
    renderSection([slot(BOWL_ID), slot('week', { slotKind: 'WEEK', placedByConfirmedGames: false }), slot('round', { placedByConfirmedGames: false, bracketSeatCount: 2 })]);

    expect(screen.getByTestId(`root-admin-league-structure-season-slot-${BOWL_ID}-games`)).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-league-structure-season-slot-week-games')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-league-structure-season-slot-round-games')).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-league-structure-season-slot-round-seeds')).toBeInTheDocument();
  });

  it('ticks the slot\'s own games, marks a proposed game and one on another slot, and saves the ticked list then closes', async () => {
    getGamesMock.mockImplementation(() => ({ data: { slot: games() } }));
    setGamesMock.mockImplementation(() => ({ data: { slot: games() } }));
    renderSection([slot(BOWL_ID)]);

    const dialog = await openGames();
    expect(within(dialog).getByTestId(`${DIALOG}-game-g-rose`)).toBeChecked();
    expect(within(dialog).getByTestId(`${DIALOG}-game-g-sugar`)).not.toBeChecked();
    expect(within(dialog).getByText(/Owls vs t-2/)).toBeInTheDocument();
    expect(within(dialog).getByTestId(`${DIALOG}-game-g-rose-proposed`)).toHaveTextContent('Proposed');
    expect(within(dialog).getByTestId(`${DIALOG}-game-g-sugar-elsewhere`)).toHaveTextContent('On another slot');
    expect(within(dialog).queryByTestId(`${DIALOG}-game-g-rose-elsewhere`)).not.toBeInTheDocument();
    expect(within(dialog).queryByTestId(`${DIALOG}-game-g-free-elsewhere`)).not.toBeInTheDocument();
    // Nothing changed yet, so nothing to save.
    expect(within(dialog).getByRole('button', { name: 'Save games' })).toBeDisabled();

    await userEvent.click(within(dialog).getByTestId(`${DIALOG}-game-g-sugar`));
    await userEvent.click(within(dialog).getByTestId(`${DIALOG}-game-g-rose`));
    await userEvent.click(within(dialog).getByTestId(`${DIALOG}-game-g-free`));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save games' }));

    await waitFor(() => expect(setGamesMock).toHaveBeenCalledTimes(1));
    expect(setGamesMock.mock.calls[0]?.[0]).toMatchObject({ path: { seasonSlotId: BOWL_ID }, body: { gameIds: ['g-sugar', 'g-free'] } });
    await waitFor(() => expect(screen.queryByTestId(DIALOG)).not.toBeInTheDocument());
  });

  it('lists the open findings the games settle, each with its severity and a link to the league\'s Findings', async () => {
    getGamesMock.mockImplementation(() => ({ data: { slot: games({ findings: [UNPLACED] }) } }));
    renderSection([slot(BOWL_ID)]);

    const dialog = await openGames();
    const finding = within(dialog).getByTestId(`${DIALOG}-finding-finding-1`);
    expect(finding).toHaveTextContent('Warning');
    expect(within(finding).getByRole('link', { name: 'See in Findings' })).toHaveAttribute('href', expect.stringContaining('league-1'));
  });

  it('shows no findings list when the games settle none', async () => {
    getGamesMock.mockImplementation(() => ({ data: { slot: games() } }));
    renderSection([slot(BOWL_ID)]);

    const dialog = await openGames();
    expect(within(dialog).queryByTestId(`${DIALOG}-findings`)).not.toBeInTheDocument();
  });

  it('shows a refused save\'s message and keeps the dialog open', async () => {
    getGamesMock.mockImplementation(() => ({ data: { slot: games() } }));
    setGamesMock.mockImplementation(() => ({
      error: { error: { code: 'SPORT_EVENT_GAMES_LOCKED', kind: 'CONFLICT', message: 'Sport event event-1 is released.' } }, response: { status: 409 },
    }));
    renderSection([slot(BOWL_ID)]);

    const dialog = await openGames();
    await userEvent.click(within(dialog).getByTestId(`${DIALOG}-game-g-free`));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save games' }));

    expect(await within(dialog).findByText('This event has been released, so its games are locked.')).toBeInTheDocument();
    expect(screen.getByTestId(DIALOG)).toBeInTheDocument();
  });

  it('shows a released slot\'s games read-only, with the locked note and nothing to save', async () => {
    getGamesMock.mockImplementation(() => ({ data: { slot: games({ editable: false }) } }));
    renderSection([slot(BOWL_ID, { sportEventId: 'event-1' })]);

    const dialog = await openGames();
    expect(within(dialog).getByTestId(`${DIALOG}-locked`)).toBeInTheDocument();
    expect(within(dialog).getByTestId(`${DIALOG}-game-g-rose`)).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Save games' })).toBeDisabled();
  });

  it('says the provider lists no games without a place when it lists none', async () => {
    getGamesMock.mockImplementation(() => ({ data: { slot: games({ games: [] }) } }));
    renderSection([slot(BOWL_ID)]);

    const dialog = await openGames();
    expect(within(dialog).getByTestId(`${DIALOG}-empty`)).toBeInTheDocument();
  });

  it('shows the read\'s failure in place of the games dialog', async () => {
    getGamesMock.mockImplementation(() => ({ error: { error: { code: 'SEASON_SLOT_NOT_FOUND', kind: 'NOT_FOUND', message: 'Season slot was not found.' } }, response: { status: 404 } }));
    renderSection([slot(BOWL_ID)]);

    await userEvent.click(screen.getByTestId(`root-admin-league-structure-season-slot-${BOWL_ID}-games`));

    expect(await screen.findByTestId('root-admin-season-slot-games-error')).toHaveTextContent('We could not load the slot\'s games from the provider.');
  });
});
