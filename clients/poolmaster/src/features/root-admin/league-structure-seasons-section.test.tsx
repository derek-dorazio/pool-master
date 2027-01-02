import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { SportLeagueSeasonDto } from '@/lib/api';
import { LeagueStructureSeasonsSection } from './league-structure-seasons-section';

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
});
