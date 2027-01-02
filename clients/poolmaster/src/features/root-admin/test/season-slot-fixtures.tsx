import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { DataMemoryRouter } from '@/test/data-memory-router';
import type { SportLeagueSeasonDto } from '@/lib/api';
import { LeagueSeasonSlotsSection } from '../league-season-slots-section';

// The Seasons read's rows for the Season tab's tests, and the tab's dated list drawn from them.

export type Phase = SportLeagueSeasonDto['phases'][number];
export type Competition = Phase['competitions'][number];
export type Slot = Competition['slots'][number];

export function season(id: string, year: number, overrides: Partial<SportLeagueSeasonDto> = {}): SportLeagueSeasonDto {
  return {
    id, name: String(year), championshipYear: year,
    startsAt: `${year}-01-01T00:00:00.000Z`, endsAt: `${year}-12-31T23:59:59.999Z`,
    isCurrent: false, providerMappings: [], phases: [], slotsNeedingDates: 0, scheduleState: null, ...overrides,
  };
}

export function phase(code: Phase['phase'], competitions: Competition[], overrides: Partial<Phase> = {}): Phase {
  return { id: `p-${code}`, phase: code, isSynced: true, status: 'SCHEDULED', isOver: false, competitions, ...overrides };
}

export function competition(code: string, slots: Slot[], overrides: Partial<Competition> = {}): Competition {
  return {
    id: `sc-${code}`, sportLeagueCompetitionId: `c-${code}`, code, orderIndex: 1, status: 'SCHEDULED', championParticipantId: null, championName: null,
    slots, slotsNeedingDates: slots.filter((candidate) => candidate.needsDates).length, ...overrides,
  };
}

/** A slot no event plays; `coveredBy` gives it one. */
export function slot(id: string, overrides: Partial<Slot> = {}): Slot {
  return {
    id, slotDefinitionId: `def-${id}`, key: 'WEEK_1', slotKind: 'WEEK', weekNumber: 1, name: null,
    startsAt: null, endsAt: null, status: 'SCHEDULED', statusSetAt: null, allowedStatusMoves: [], seriesFormat: 'SINGLE_GAME', seriesGames: 1, pairing: 'FIXED',
    isTestData: false, label: null, window: null, sportEventId: null, placedByWindow: false, placedByConfirmedGames: false, windowRefusal: 'SEASON_SLOT_TAKES_NO_WINDOW', needsDates: false, bracketSeatCount: 0, event: null, openFindingCount: 0, ...overrides,
  };
}

/** The fields of a slot an event covers. */
export function coveredBy(id: string, name: string, overrides: Partial<NonNullable<Slot['event']>> = {}): Pick<Slot, 'sportEventId' | 'event'> {
  return { sportEventId: id, event: { id, name, weekName: null, status: 'SCHEDULED', autoReleaseOutcome: null, contestCount: 0, openFindingCount: 0, ...overrides } };
}

/** Draws the dated list; the test answers `listSportLeagueSeasons` itself. `beside` stands next to it. */
export function renderSeasonSlots(beside: ReactNode = null) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <DataMemoryRouter>
        {beside}
        <LeagueSeasonSlotsSection sportLeague={{ id: 'league-1', sportUrlSegment: 'football', timeZone: 'America/Chicago' }} />
      </DataMemoryRouter>
    </QueryClientProvider>,
  );
}

const ROW = 'root-admin-league-season-slot';

/** Opens a slot's "⋯" menu. */
export async function openSlotMenu(slotId: string) {
  await userEvent.click(await screen.findByTestId(`${ROW}-${slotId}-actions`));
}

/** Picks one of a slot's actions from its "⋯" menu. */
export async function chooseSlotAction(slotId: string, action: string) {
  await openSlotMenu(slotId);
  await userEvent.click(await screen.findByTestId(`${ROW}-${slotId}-${action}`));
}
