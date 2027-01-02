import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { SportLeagueSeasonDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { LeagueStructureSeasonSlotsSection, LeagueStructureSeasonsSection } from './league-structure-seasons-section';
import { useSyncFindingCountsQuery } from './use-sync-findings';

/** Anything on screen that shows the Findings count, as Manage's bar does: it stands in for the bar here. */
function FindingsCount() {
  const counts = useSyncFindingCountsQuery();
  return <span data-testid="root-admin-findings-tab-open">{counts.data}</span>;
}

function season(id: string, year: number, overrides: Partial<SportLeagueSeasonDto> = {}): SportLeagueSeasonDto {
  return {
    id, name: String(year), championshipYear: year,
    startsAt: `${year}-01-01T00:00:00.000Z`, endsAt: `${year}-12-31T23:59:59.999Z`,
    isCurrent: false, providerMappings: [], phases: [], slotsNeedingDates: 0, scheduleState: null, ...overrides,
  };
}

type Competition = SportLeagueSeasonDto['phases'][number]['competitions'][number];
type Slot = Competition['slots'][number];

function competition(code: string, slots: Slot[], overrides: Partial<Competition> = {}): Competition {
  return {
    id: `sc-${code}`, sportLeagueCompetitionId: `c-${code}`, code, orderIndex: 1, status: 'SCHEDULED', championParticipantId: null, championName: null,
    slots, slotsNeedingDates: slots.filter((candidate) => candidate.needsDates).length, ...overrides,
  };
}

function slot(id: string, overrides: Partial<Slot> = {}): Slot {
  return {
    id, slotDefinitionId: `def-${id}`, key: 'WEEK_1', slotKind: 'WEEK', weekNumber: 1, name: null,
    startsAt: null, endsAt: null, status: 'SCHEDULED', statusSetAt: null, allowedStatusMoves: ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'], seriesFormat: 'SINGLE_GAME', seriesGames: 1, pairing: 'FIXED',
    isTestData: false, label: null, window: null, sportEventId: null, placedByWindow: false, placedByConfirmedGames: false, windowRefusal: null, needsDates: false, bracketSeatCount: 0, event: null, openFindingCount: 0, ...overrides,
  };
}

const CURRENT = season('s2026', 2026, {
  isCurrent: true,
  providerMappings: [{ id: 'm1', providerId: '6f1e9a52-0000-4000-8000-000000000001', providerName: 'BALLDONTLIE', providerLeagueId: 'pl-nfl', providerLeagueCode: 'nfl', providerSeasonId: '2026' }],
  phases: [{ id: 'p-reg', phase: 'REGULAR', isSynced: true, status: 'IN_PROGRESS', isOver: false, competitions: [competition('REGULAR', [slot('synced'), slot('test', { isTestData: true, label: 'QA A' })], { status: 'IN_PROGRESS' })] }],
});
const EARLIER = season('s2025', 2025);

const { countFindingsMock, getSeatsMock, setSeatsMock, loadSeedsMock } = vi.hoisted(() => ({ countFindingsMock: vi.fn(), getSeatsMock: vi.fn(), setSeatsMock: vi.fn(), loadSeedsMock: vi.fn() }));
bindApiMocks({ countProviderSyncFindings: countFindingsMock, getSeasonSlotBracketSeats: getSeatsMock, setSeasonSlotBracketSeats: setSeatsMock, loadSeasonSlotProviderSeeds: loadSeedsMock });

function renderIn(node: React.ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>);
}

describe('LeagueStructureSeasonsSection', () => {
  it('lists each Season with whether it is current and its provider ids, and opens a current Season to read with its competitions, their status and its slot count', async () => {
    renderIn(<LeagueStructureSeasonsSection sportLeagueId="league-1" seasons={[CURRENT, EARLIER]} timeZone="America/New_York" />);

    expect(screen.getByText('America/New_York')).toBeInTheDocument();
    const current = screen.getByTestId('root-admin-league-structure-season-2026');
    expect(within(current).getByText('Yes')).toBeInTheDocument();
    expect(within(current).getByText(/BALLDONTLIE/)).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-league-structure-season-2025')).getByText('No')).toBeInTheDocument();

    await userEvent.click(within(current).getByRole('button', { name: /open/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Yes')).toBeInTheDocument();
    expect(within(dialog).getByText('2')).toBeInTheDocument();
    expect(within(dialog).getByTestId('root-admin-league-structure-season-competition-REGULAR')).toHaveTextContent('REGULAR · In progress');
    expect(within(dialog).queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
  });

  it('opens a Season with no provider id to read as not current, with no provider ids, no competitions, no slots and none needing dates', async () => {
    renderIn(<LeagueStructureSeasonsSection sportLeagueId="league-1" seasons={[EARLIER]} timeZone="UTC" />);

    await userEvent.click(within(screen.getByTestId('root-admin-league-structure-season-2025')).getByRole('button', { name: /open/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('No')).toBeInTheDocument();
    // Provider ids, Competitions and Needs dates all read None.
    expect(within(dialog).getAllByText('None')).toHaveLength(3);
    expect(within(dialog).getByText('0')).toBeInTheDocument();
  });

  it('names a completed competition\'s champion after its status, and no champion for one still in progress', async () => {
    const decided = season('s2024', 2024, {
      phases: [{ id: 'p-post', phase: 'POSTSEASON', isSynced: true, status: 'COMPLETED', isOver: true, competitions: [
        competition('CFP', [slot('final')], { status: 'COMPLETED', championParticipantId: 'osu', championName: 'Ohio State' }),
        competition('BOWLS', [slot('bowl')], { status: 'IN_PROGRESS' }),
      ] }],
    });
    renderIn(<LeagueStructureSeasonsSection sportLeagueId="league-1" seasons={[decided]} timeZone="UTC" />);

    await userEvent.click(within(screen.getByTestId('root-admin-league-structure-season-2024')).getByRole('button', { name: /open/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('root-admin-league-structure-season-competition-CFP')).toHaveTextContent('CFP · Completed · Ohio State');
    expect(within(dialog).getByTestId('root-admin-league-structure-season-competition-BOWLS')).toHaveTextContent(/^BOWLS · In progress$/);
  });

  it('says the league has no Seasons when it has none', () => {
    renderIn(<LeagueStructureSeasonsSection sportLeagueId="league-1" seasons={[]} timeZone="UTC" />);

    expect(screen.getByText('No Seasons for this league.')).toBeInTheDocument();
  });
});

const WINDOWED = season('s2027', 2027, {
  isCurrent: true,
  slotsNeedingDates: 2,
  phases: [{
    id: 'p-post', phase: 'POSTSEASON', isSynced: true, status: 'SCHEDULED', isOver: false,
    competitions: [competition('CFP', [
      slot('first', { placedByWindow: true, windowRefusal: null, needsDates: true, window: { startsAt: '2026-12-18T10:00:00.000Z', endsAt: '2026-12-20T12:00:00.000Z', status: 'TENTATIVE' } }),
      slot('quarter', { placedByWindow: true, window: { startsAt: '2026-12-30T10:00:00.000Z', endsAt: '2027-01-02T12:00:00.000Z', status: 'CONFIRMED' } }),
      slot('final', { placedByWindow: true, windowRefusal: null, needsDates: true }),
    ])],
  }],
});

describe('Slots that need dates', () => {
  it('badges a Season with how many of its slots need dates, a dash for one with none, and names them by competition in its dialog', async () => {
    renderIn(<LeagueStructureSeasonsSection sportLeagueId="league-1" seasons={[WINDOWED, EARLIER]} timeZone="UTC" />);

    const windowed = screen.getByTestId('root-admin-league-structure-season-2027');
    expect(within(windowed).getByText('Needs dates 2')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-league-structure-season-2025')).getByText('—')).toBeInTheDocument();

    await userEvent.click(within(windowed).getByRole('button', { name: /open/i }));
    expect(within(await screen.findByRole('dialog')).getByText('CFP 2')).toBeInTheDocument();
  });

  it('badges each slot that needs dates and shows a slot\'s window status, blank for a slot with no window', () => {
    renderIn(<LeagueStructureSeasonSlotsSection seasons={[WINDOWED]} sportLeagueId="league-1" timeZone="America/New_York" />);

    expect(screen.getByTestId('root-admin-league-structure-season-slot-first-needs-dates')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-league-structure-season-slot-final-needs-dates')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-league-structure-season-slot-quarter-needs-dates')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-league-structure-season-slot-first')).getByText('Tentative')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-league-structure-season-slot-quarter')).getByText('Confirmed')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-league-structure-season-slot-final')).queryByText(/Tentative|Confirmed/)).not.toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-league-structure-season-slot-first')).getByText('CFP')).toBeInTheDocument();
  });
});

describe('LeagueStructureSeasonSlotsSection', () => {
  it('lists the current Season\'s slots with a test slot\'s label and a synced slot\'s blank one', () => {
    renderIn(<LeagueStructureSeasonSlotsSection seasons={[CURRENT, EARLIER]} sportLeagueId="league-1" timeZone="America/New_York" />);

    expect(within(screen.getByTestId('root-admin-league-structure-season-slot-test')).getByText('QA A')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-league-structure-season-slot-synced')).toBeInTheDocument();
  });

  it('lists every Season\'s slots when no Season is current, and says so when there are none', () => {
    const { unmount } = renderIn(<LeagueStructureSeasonSlotsSection seasons={[{ ...CURRENT, isCurrent: false }]} sportLeagueId="league-1" timeZone="America/New_York" />);
    expect(screen.getByTestId('root-admin-league-structure-season-slot-synced')).toBeInTheDocument();
    unmount();

    renderIn(<LeagueStructureSeasonSlotsSection seasons={[]} sportLeagueId="league-1" timeZone="America/New_York" />);
    expect(screen.getByText('No Season slots for this league.')).toBeInTheDocument();
  });
});

describe('LeagueStructureSeasonSlotsSection, a slot\'s seeds', () => {
  const seeded = season('s2026', 2026, {
    isCurrent: true,
    phases: [{ id: 'p-post', phase: 'POSTSEASON', isSynced: true, status: 'SCHEDULED', isOver: false, competitions: [competition('PLAYOFFS', [
      slot('round-1', { key: 'ROUND_1', slotKind: 'QUARTERFINAL', weekNumber: null, bracketSeatCount: 2 }),
      slot('final', { key: 'FINAL', slotKind: 'FINAL', weekNumber: null }),
    ])] }],
  });
  const seats = {
    seasonSlotId: 'round-1',
    editable: true,
    namesEditable: true,
    groups: [{ id: 'league', code: 'LEAGUE', name: 'League', conferenceId: null, namedPerSeason: false, seasonName: null, shownName: 'League' }],
    teams: [{ participantId: 'p-owls', name: 'Owls' }, { participantId: 'p-hawks', name: 'Hawks' }],
    seats: [
      { id: 'seat-1', seedGroupId: 'league', groupSetPerSeason: false, seed: 1, matchNumber: 1, participantId: null, choices: [{ participantId: 'p-owls', name: 'Owls' }, { participantId: 'p-hawks', name: 'Hawks' }], groupChoices: [] },
      { id: 'seat-2', seedGroupId: 'league', groupSetPerSeason: false, seed: 2, matchNumber: 1, participantId: null, choices: [{ participantId: 'p-owls', name: 'Owls' }, { participantId: 'p-hawks', name: 'Hawks' }], groupChoices: [] },
    ],
    providerSeeds: 'NOT_SENT' as const,
  };

  it('offers Seeds only on a slot with bracket seats, and sets a seat to one of the Season\'s teams its group allows before any event exists', async () => {
    getSeatsMock.mockImplementation(() => ({ data: { slot: seats } }));
    setSeatsMock.mockImplementation(() => ({ data: { slot: seats } }));
    renderIn(<LeagueStructureSeasonSlotsSection seasons={[seeded]} sportLeagueId="league-1" timeZone="America/New_York" />);

    expect(screen.queryByTestId('root-admin-league-structure-season-slot-final-seeds')).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('root-admin-league-structure-season-slot-round-1-seeds'));
    const dialog = await screen.findByTestId('root-admin-season-slot-seats-dialog');
    const seat = within(dialog).getByTestId('root-admin-season-slot-seats-dialog-seat-seat-1');
    expect(within(seat).getAllByRole('option').map((option) => option.textContent)).toEqual(['Empty', 'Owls', 'Hawks']);
    expect(within(dialog).queryByTestId('root-admin-season-slot-seats-dialog-load-provider-seeds')).not.toBeInTheDocument();
    await userEvent.selectOptions(seat, 'p-owls');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save seeds' }));

    await waitFor(() => expect(setSeatsMock).toHaveBeenCalledTimes(1));
    expect(setSeatsMock.mock.calls[0]?.[0]).toMatchObject({ path: { seasonSlotId: 'round-1' }, body: { seats: [{ seatId: 'seat-1', participantId: 'p-owls' }] } });
    await waitFor(() => expect(screen.queryByTestId('root-admin-season-slot-seats-dialog')).not.toBeInTheDocument());
  });

  it('sets a seat whose group the Season sets with a group picked beside its team, and gives a seat with a fixed group no group field', async () => {
    const third = { id: 'seat-3', seedGroupId: null, groupSetPerSeason: true, seed: 3, matchNumber: 2, participantId: null, choices: [{ participantId: 'p-hawks', name: 'Hawks' }], groupChoices: [] };
    const withThird = { ...seats, seats: [...seats.seats, third] };
    getSeatsMock.mockImplementation(() => ({ data: { slot: withThird } }));
    setSeatsMock.mockImplementation(() => ({ data: { slot: withThird } }));
    renderIn(<LeagueStructureSeasonSlotsSection seasons={[seeded]} sportLeagueId="league-1" timeZone="America/New_York" />);

    await userEvent.click(screen.getByTestId('root-admin-league-structure-season-slot-round-1-seeds'));
    const dialog = await screen.findByTestId('root-admin-season-slot-seats-dialog');
    expect(within(dialog).queryByTestId('root-admin-season-slot-seats-dialog-seat-group-seat-1')).not.toBeInTheDocument();
    const group = within(dialog).getByTestId('root-admin-season-slot-seats-dialog-seat-group-seat-3');
    expect(within(group).getAllByRole('option').map((option) => option.textContent)).toEqual(['No group', 'League']);
    await userEvent.selectOptions(group, 'league');
    await userEvent.selectOptions(within(dialog).getByTestId('root-admin-season-slot-seats-dialog-seat-seat-3'), 'p-hawks');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save seeds' }));

    await waitFor(() => expect(setSeatsMock).toHaveBeenCalledTimes(1));
    expect(setSeatsMock.mock.calls[0]?.[0]).toMatchObject({ body: { seats: [{ seatId: 'seat-3', participantId: 'p-hawks', seedGroupId: 'league' }] } });
  });

  it('reads the Findings count again after seats are set and after seeds are loaded, since either can fill the empty seats a finding is about', async () => {
    const sent = { ...seats, providerSeeds: 'SENT' as const };
    countFindingsMock.mockReset();
    countFindingsMock.mockResolvedValue({ data: { needsAction: 1, sportLeagues: [], withoutSportLeague: 0 } });
    getSeatsMock.mockImplementation(() => ({ data: { slot: sent } }));
    loadSeedsMock.mockImplementation(() => ({ data: { slot: sent } }));
    setSeatsMock.mockImplementation(() => ({ data: { slot: sent } }));
    renderIn(<><FindingsCount /><LeagueStructureSeasonSlotsSection seasons={[seeded]} sportLeagueId="league-1" timeZone="America/New_York" /></>);
    await waitFor(() => expect(countFindingsMock).toHaveBeenCalledTimes(1));

    await userEvent.click(screen.getByTestId('root-admin-league-structure-season-slot-round-1-seeds'));
    const dialog = await screen.findByTestId('root-admin-season-slot-seats-dialog');
    await userEvent.click(within(dialog).getByTestId('root-admin-season-slot-seats-dialog-load-provider-seeds'));
    await waitFor(() => expect(countFindingsMock).toHaveBeenCalledTimes(2));

    await userEvent.selectOptions(within(dialog).getByTestId('root-admin-season-slot-seats-dialog-seat-seat-1'), 'p-owls');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save seeds' }));
    await waitFor(() => expect(countFindingsMock).toHaveBeenCalledTimes(3));
  });

  it('loads the seeds a provider sends into the seats with one press, and keeps the dialog open to review them', async () => {
    const loaded = { ...seats, providerSeeds: 'SENT' as const, seats: [{ ...seats.seats[0], participantId: 'p-owls' }, { ...seats.seats[1], participantId: 'p-hawks' }] };
    getSeatsMock.mockImplementationOnce(() => ({ data: { slot: { ...seats, providerSeeds: 'SENT' } } })).mockImplementation(() => ({ data: { slot: loaded } }));
    loadSeedsMock.mockImplementation(() => ({ data: { slot: loaded } }));
    renderIn(<LeagueStructureSeasonSlotsSection seasons={[seeded]} sportLeagueId="league-1" timeZone="America/New_York" />);

    await userEvent.click(screen.getByTestId('root-admin-league-structure-season-slot-round-1-seeds'));
    const dialog = await screen.findByTestId('root-admin-season-slot-seats-dialog');
    await userEvent.click(within(dialog).getByTestId('root-admin-season-slot-seats-dialog-load-provider-seeds'));

    await waitFor(() => expect(loadSeedsMock).toHaveBeenCalledTimes(1));
    expect(loadSeedsMock.mock.calls[0]?.[0]).toMatchObject({ path: { seasonSlotId: 'round-1' } });
    await waitFor(() => expect(within(dialog).getByTestId('root-admin-season-slot-seats-dialog-seat-seat-2')).toHaveValue('p-hawks'));
    expect(screen.getByTestId('root-admin-season-slot-seats-dialog')).toBeInTheDocument();
  });

  it('shows the provider\'s refusal of a seed load in the seats dialog', async () => {
    getSeatsMock.mockImplementation(() => ({ data: { slot: { ...seats, providerSeeds: 'SENT' } } }));
    loadSeedsMock.mockImplementation(() => ({ error: { error: { code: 'PROVIDER_LEAGUE_REFUSED', kind: 'VALIDATION', message: 'The provider refused this league.' } }, response: { status: 422 } }));
    renderIn(<LeagueStructureSeasonSlotsSection seasons={[seeded]} sportLeagueId="league-1" timeZone="America/New_York" />);

    await userEvent.click(screen.getByTestId('root-admin-league-structure-season-slot-round-1-seeds'));
    const dialog = await screen.findByTestId('root-admin-season-slot-seats-dialog');
    await userEvent.click(within(dialog).getByTestId('root-admin-season-slot-seats-dialog-load-provider-seeds'));

    expect(await within(dialog).findByText('The provider refused this league.')).toBeInTheDocument();
  });

  it('shows a released slot\'s seats read-only, with no seat to change, no seeds to load and nothing to save, and closes on Escape', async () => {
    getSeatsMock.mockImplementation(() => ({ data: { slot: { ...seats, editable: false, providerSeeds: 'SENT' } } }));
    const released = { ...seeded, phases: seeded.phases.map((phase) => ({ ...phase, competitions: phase.competitions.map((each) => ({ ...each, slots: each.slots.map((one) => ({ ...one, sportEventId: 'event-1' })) })) })) };
    renderIn(<LeagueStructureSeasonSlotsSection seasons={[released]} sportLeagueId="league-1" timeZone="America/New_York" />);

    await userEvent.click(screen.getByTestId('root-admin-league-structure-season-slot-round-1-seeds'));
    const dialog = await screen.findByTestId('root-admin-season-slot-seats-dialog');

    expect(within(dialog).getByTestId('root-admin-season-slot-seats-dialog-seat-seat-1')).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Save seeds' })).toBeDisabled();
    expect(within(dialog).queryByTestId('root-admin-season-slot-seats-dialog-load-provider-seeds')).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-season-slot-seats-dialog')).not.toBeInTheDocument());
  });

  it('names a region afresh for the Season even after the slot\'s event is released, sending only the name in the seats request and no seats', async () => {
    const region = { id: 'region-1', code: 'REGION_1', name: 'Region 1', conferenceId: null, namedPerSeason: true, seasonName: null, shownName: 'Region 1' };
    const named = { ...seats, editable: false, groups: [region], seats: seats.seats.map((seat) => ({ ...seat, seedGroupId: 'region-1' })) };
    getSeatsMock.mockImplementation(() => ({ data: { slot: named } }));
    setSeatsMock.mockImplementation(() => ({ data: { slot: { ...named, groups: [{ ...region, seasonName: 'South', shownName: 'South' }] } } }));
    const released = { ...seeded, phases: seeded.phases.map((phase) => ({ ...phase, competitions: phase.competitions.map((each) => ({ ...each, slots: each.slots.map((one) => ({ ...one, sportEventId: 'event-1' })) })) })) };
    renderIn(<LeagueStructureSeasonSlotsSection seasons={[released]} sportLeagueId="league-1" timeZone="America/New_York" />);

    await userEvent.click(screen.getByTestId('root-admin-league-structure-season-slot-round-1-seeds'));
    const dialog = await screen.findByTestId('root-admin-season-slot-seats-dialog');
    expect(within(dialog).getByTestId('root-admin-season-slot-seats-dialog-seat-seat-1')).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Save seeds' })).toBeDisabled();
    await userEvent.type(within(dialog).getByTestId('root-admin-season-slot-seats-dialog-group-name-region-1'), ' South ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save seeds' }));

    await waitFor(() => expect(setSeatsMock).toHaveBeenCalledTimes(1));
    expect(setSeatsMock.mock.calls[0]?.[0]).toMatchObject({ path: { seasonSlotId: 'round-1' }, body: { seedGroupNames: [{ seedGroupId: 'region-1', name: 'South' }] } });
    expect(setSeatsMock.mock.calls[0]?.[0]).not.toHaveProperty('body.seats');
    await waitFor(() => expect(screen.queryByTestId('root-admin-season-slot-seats-dialog')).not.toBeInTheDocument());
  });

  it('offers no region name to change, and nothing to save, once the API answers the names cannot change', async () => {
    const region = { id: 'region-1', code: 'REGION_1', name: 'Region 1', conferenceId: null, namedPerSeason: true, seasonName: 'East', shownName: 'East' };
    getSeatsMock.mockImplementation(() => ({ data: { slot: { ...seats, editable: false, namesEditable: false, groups: [region], seats: seats.seats.map((seat) => ({ ...seat, seedGroupId: 'region-1' })) } } }));
    renderIn(<LeagueStructureSeasonSlotsSection seasons={[seeded]} sportLeagueId="league-1" timeZone="America/New_York" />);

    await userEvent.click(screen.getByTestId('root-admin-league-structure-season-slot-round-1-seeds'));
    const dialog = await screen.findByTestId('root-admin-season-slot-seats-dialog');
    const name = within(dialog).getByTestId('root-admin-season-slot-seats-dialog-group-name-region-1');
    expect(name).toBeDisabled();
    expect(name).toHaveValue('East');
    expect(within(dialog).getByRole('button', { name: 'Save seeds' })).toBeDisabled();
  });

  it('saves a region\'s name and a seat in one request, the names and the seats together', async () => {
    const region = { id: 'region-1', code: 'REGION_1', name: 'Region 1', conferenceId: null, namedPerSeason: true, seasonName: null, shownName: 'Region 1' };
    const named = { ...seats, groups: [...seats.groups, region] };
    getSeatsMock.mockImplementation(() => ({ data: { slot: named } }));
    setSeatsMock.mockImplementation(() => ({ data: { slot: named } }));
    renderIn(<LeagueStructureSeasonSlotsSection seasons={[seeded]} sportLeagueId="league-1" timeZone="America/New_York" />);

    await userEvent.click(screen.getByTestId('root-admin-league-structure-season-slot-round-1-seeds'));
    const dialog = await screen.findByTestId('root-admin-season-slot-seats-dialog');
    await userEvent.type(within(dialog).getByTestId('root-admin-season-slot-seats-dialog-group-name-region-1'), 'South');
    await userEvent.selectOptions(within(dialog).getByTestId('root-admin-season-slot-seats-dialog-seat-seat-1'), 'p-owls');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save seeds' }));

    await waitFor(() => expect(setSeatsMock).toHaveBeenCalledTimes(1));
    expect(setSeatsMock.mock.calls[0]?.[0]).toMatchObject({
      body: { seedGroupNames: [{ seedGroupId: 'region-1', name: 'South' }], seats: [{ seatId: 'seat-1', participantId: 'p-owls' }] },
    });
  });

  it('shows the read\'s failure in place of the seats dialog', async () => {
    getSeatsMock.mockImplementation(() => ({ error: { error: { code: 'SEASON_SLOT_NOT_FOUND', kind: 'NOT_FOUND', message: 'Season slot round-1 was not found.' } }, response: { status: 404 } }));
    renderIn(<LeagueStructureSeasonSlotsSection seasons={[seeded]} sportLeagueId="league-1" timeZone="America/New_York" />);

    await userEvent.click(screen.getByTestId('root-admin-league-structure-season-slot-round-1-seeds'));

    expect(await screen.findByTestId('root-admin-season-slot-seeds-error')).toHaveTextContent('We could not load the seeds.');
  });
});
