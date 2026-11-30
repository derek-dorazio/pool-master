import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { SportLeagueSeasonDto } from '@/lib/api';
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
    isTestData: false, label: null, window: null, sportEventId: null, takesTestEvent: false, placedByWindow: false, needsDates: false, ...overrides,
  };
}

const CURRENT = season('s2026', 2026, {
  isCurrent: true,
  providerMappings: [{ id: 'm1', providerId: 'balldontlie', providerName: 'BALLDONTLIE', providerLeagueCode: 'nfl', providerSeasonId: '2026' }],
  phases: [{ id: 'p-reg', phase: 'REGULAR', isSynced: true, status: 'IN_PROGRESS', competitions: [competition('REGULAR', [slot('synced'), slot('test', { isTestData: true, label: 'QA A' })], { status: 'IN_PROGRESS' })] }],
});
const EARLIER = season('s2025', 2025);

function renderIn(node: React.ReactNode) {
  return render(<MemoryRouter>{node}</MemoryRouter>);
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
