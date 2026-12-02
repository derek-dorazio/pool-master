import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { SportLeagueSeasonDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { LeagueStructureSeasonSlotsSection, LeagueStructureSeasonsSection } from './league-structure-seasons-section';

function season(id: string, year: number, overrides: Partial<SportLeagueSeasonDto> = {}): SportLeagueSeasonDto {
  return {
    id, name: String(year), championshipYear: year,
    startsAt: `${year}-01-01T00:00:00.000Z`, endsAt: `${year}-12-31T23:59:59.999Z`,
    isCurrent: false, providerMappings: [], phases: [], slotsNeedingDates: 0, ...overrides,
  };
}

type Competition = SportLeagueSeasonDto['phases'][number]['competitions'][number];
type Slot = Competition['slots'][number];

function competition(code: string, slots: Slot[], overrides: Partial<Competition> = {}): Competition {
  return {
    id: `sc-${code}`, sportLeagueCompetitionId: `c-${code}`, code, orderIndex: 1, status: 'SCHEDULED', championParticipantId: null,
    slots, slotsNeedingDates: slots.filter((candidate) => candidate.needsDates).length, ...overrides,
  };
}

function slot(id: string, overrides: Partial<Slot> = {}): Slot {
  return {
    id, slotDefinitionId: `def-${id}`, key: 'WEEK_1', slotKind: 'WEEK', weekNumber: 1, name: null,
    startsAt: null, endsAt: null, status: 'SCHEDULED', statusSetAt: null, allowedStatusMoves: ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'], seriesFormat: 'SINGLE_GAME', seriesGames: 1, pairing: 'FIXED',
    isTestData: false, label: null, window: null, sportEventId: null, takesTestEvent: false, placedByWindow: false, needsDates: false, bracketSeatCount: 0, ...overrides,
  };
}

const CURRENT = season('s2026', 2026, {
  isCurrent: true,
  providerMappings: [{ id: 'm1', providerId: 'balldontlie', providerName: 'BALLDONTLIE', providerLeagueCode: 'nfl', providerSeasonId: '2026' }],
  phases: [{ id: 'p-reg', phase: 'REGULAR', isSynced: true, status: 'IN_PROGRESS', competitions: [competition('REGULAR', [slot('synced'), slot('test', { isTestData: true, label: 'QA A' })], { status: 'IN_PROGRESS' })] }],
});
const EARLIER = season('s2025', 2025);

const { getSeatsMock, setSeatsMock } = vi.hoisted(() => ({ getSeatsMock: vi.fn(), setSeatsMock: vi.fn() }));
bindApiMocks({ getSeasonSlotBracketSeats: getSeatsMock, setSeasonSlotBracketSeats: setSeatsMock });

function renderIn(node: React.ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>);
}

describe('LeagueStructureSeasonsSection', () => {
  it('lists each Season with whether it is current and its provider ids, and opens a current Season to read with its competitions, their status and its slot count', async () => {
    renderIn(<LeagueStructureSeasonsSection seasons={[CURRENT, EARLIER]} timeZone="America/New_York" />);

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
    renderIn(<LeagueStructureSeasonsSection seasons={[EARLIER]} timeZone="UTC" />);

    await userEvent.click(within(screen.getByTestId('root-admin-league-structure-season-2025')).getByRole('button', { name: /open/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('No')).toBeInTheDocument();
    // Provider ids, Competitions and Needs dates all read None.
    expect(within(dialog).getAllByText('None')).toHaveLength(3);
    expect(within(dialog).getByText('0')).toBeInTheDocument();
  });

  it('says the league has no Seasons when it has none', () => {
    renderIn(<LeagueStructureSeasonsSection seasons={[]} timeZone="UTC" />);

    expect(screen.getByText('No Seasons for this league.')).toBeInTheDocument();
  });
});

const WINDOWED = season('s2027', 2027, {
  isCurrent: true,
  slotsNeedingDates: 2,
  phases: [{
    id: 'p-post', phase: 'POSTSEASON', isSynced: true, status: 'SCHEDULED',
    competitions: [competition('CFP', [
      slot('first', { placedByWindow: true, needsDates: true, window: { startsAt: '2026-12-18T10:00:00.000Z', endsAt: '2026-12-20T12:00:00.000Z', status: 'TENTATIVE' } }),
      slot('quarter', { placedByWindow: true, window: { startsAt: '2026-12-30T10:00:00.000Z', endsAt: '2027-01-02T12:00:00.000Z', status: 'CONFIRMED' } }),
      slot('final', { placedByWindow: true, needsDates: true }),
    ])],
  }],
});

describe('Slots that need dates', () => {
  it('badges a Season with how many of its slots need dates, a dash for one with none, and names them by competition in its dialog', async () => {
    renderIn(<LeagueStructureSeasonsSection seasons={[WINDOWED, EARLIER]} timeZone="UTC" />);

    const windowed = screen.getByTestId('root-admin-league-structure-season-2027');
    expect(within(windowed).getByText('Needs dates 2')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-league-structure-season-2025')).getByText('—')).toBeInTheDocument();

    await userEvent.click(within(windowed).getByRole('button', { name: /open/i }));
    expect(within(await screen.findByRole('dialog')).getByText('CFP 2')).toBeInTheDocument();
  });

  it('badges each slot that needs dates and shows a slot\'s window status, blank for a slot with no window', () => {
    renderIn(<LeagueStructureSeasonSlotsSection seasons={[WINDOWED]} />);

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
    renderIn(<LeagueStructureSeasonSlotsSection seasons={[CURRENT, EARLIER]} />);

    expect(within(screen.getByTestId('root-admin-league-structure-season-slot-test')).getByText('QA A')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-league-structure-season-slot-synced')).toBeInTheDocument();
  });

  it('lists every Season\'s slots when no Season is current, and says so when there are none', () => {
    const { unmount } = renderIn(<LeagueStructureSeasonSlotsSection seasons={[{ ...CURRENT, isCurrent: false }]} />);
    expect(screen.getByTestId('root-admin-league-structure-season-slot-synced')).toBeInTheDocument();
    unmount();

    renderIn(<LeagueStructureSeasonSlotsSection seasons={[]} />);
    expect(screen.getByText('No Season slots for this league.')).toBeInTheDocument();
  });
});

describe('LeagueStructureSeasonSlotsSection, a slot\'s seeds', () => {
  const seeded = season('s2026', 2026, {
    isCurrent: true,
    phases: [{ id: 'p-post', phase: 'POSTSEASON', isSynced: true, status: 'SCHEDULED', competitions: [competition('PLAYOFFS', [
      slot('round-1', { key: 'ROUND_1', slotKind: 'QUARTERFINAL', weekNumber: null, bracketSeatCount: 2 }),
      slot('final', { key: 'FINAL', slotKind: 'FINAL', weekNumber: null }),
    ])] }],
  });
  const seats = {
    seasonSlotId: 'round-1',
    editable: true,
    groups: [{ id: 'league', name: 'League' }],
    teams: [{ participantId: 'p-owls', name: 'Owls' }, { participantId: 'p-hawks', name: 'Hawks' }],
    seats: [
      { id: 'seat-1', seedGroupId: 'league', seed: 1, matchNumber: 1, participantId: null },
      { id: 'seat-2', seedGroupId: 'league', seed: 2, matchNumber: 1, participantId: null },
    ],
  };

  it('offers Seeds only on a slot with bracket seats, and sets a seat to one of the Season\'s teams its group allows before any event exists', async () => {
    getSeatsMock.mockImplementation(() => ({ data: { slot: seats } }));
    setSeatsMock.mockImplementation(() => ({ data: { slot: seats } }));
    renderIn(<LeagueStructureSeasonSlotsSection seasons={[seeded]} />);

    expect(screen.queryByTestId('root-admin-league-structure-season-slot-final-seeds')).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('root-admin-league-structure-season-slot-round-1-seeds'));
    const dialog = await screen.findByTestId('root-admin-season-slot-seats-dialog');
    const seat = within(dialog).getByTestId('root-admin-season-slot-seats-dialog-seat-seat-1');
    expect(within(seat).getAllByRole('option').map((option) => option.textContent)).toEqual(['Empty', 'Owls', 'Hawks']);
    await userEvent.selectOptions(seat, 'p-owls');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save seeds' }));

    await waitFor(() => expect(setSeatsMock).toHaveBeenCalledTimes(1));
    expect(setSeatsMock.mock.calls[0]?.[0]).toMatchObject({ path: { seasonSlotId: 'round-1' }, body: { seats: [{ seatId: 'seat-1', participantId: 'p-owls' }] } });
    await waitFor(() => expect(screen.queryByTestId('root-admin-season-slot-seats-dialog')).not.toBeInTheDocument());
  });

  it('shows a released slot\'s seats read-only, with no seat to change and nothing to save, and closes on Escape', async () => {
    getSeatsMock.mockImplementation(() => ({ data: { slot: { ...seats, editable: false } } }));
    const released = { ...seeded, phases: seeded.phases.map((phase) => ({ ...phase, competitions: phase.competitions.map((each) => ({ ...each, slots: each.slots.map((one) => ({ ...one, sportEventId: 'event-1' })) })) })) };
    renderIn(<LeagueStructureSeasonSlotsSection seasons={[released]} />);

    await userEvent.click(screen.getByTestId('root-admin-league-structure-season-slot-round-1-seeds'));
    const dialog = await screen.findByTestId('root-admin-season-slot-seats-dialog');

    expect(within(dialog).getByTestId('root-admin-season-slot-seats-dialog-seat-seat-1')).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Save seeds' })).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-season-slot-seats-dialog')).not.toBeInTheDocument());
  });

  it('shows the read\'s failure in place of the seats dialog', async () => {
    getSeatsMock.mockImplementation(() => ({ error: { error: { code: 'SEASON_SLOT_NOT_FOUND', message: 'Season slot round-1 was not found.' } }, response: { status: 404 } }));
    renderIn(<LeagueStructureSeasonSlotsSection seasons={[seeded]} />);

    await userEvent.click(screen.getByTestId('root-admin-league-structure-season-slot-round-1-seeds'));

    expect(await screen.findByTestId('root-admin-season-slot-seeds-error')).toHaveTextContent('We could not load the seeds.');
  });
});
