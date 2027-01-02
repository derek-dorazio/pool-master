import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SportLeagueSeasonDto } from '@/lib/api';
import { dateTimeLocalValueToIso } from '@/features/shared/ui';
import { bindApiMocks } from '@/test/msw-api';
import { LeagueStructureSeasonSlotsSection } from './league-structure-seasons-section';

// A Season slot opened from the Structure tab's Season slots: read in full, and its date window
// set by a root admin where the league's provider places it by window.

const { setWindowMock } = vi.hoisted(() => ({ setWindowMock: vi.fn() }));
bindApiMocks({ setSeasonSlotWindow: setWindowMock });

const DIALOG = 'root-admin-season-slot-dialog';
// The league's zone, not the viewer's: its published schedule is in it.
const ZONE = 'America/Chicago';

type Slot = SportLeagueSeasonDto['phases'][number]['competitions'][number]['slots'][number];

function slot(id: string, overrides: Partial<Slot> = {}): Slot {
  return {
    id, slotDefinitionId: `def-${id}`, key: 'FIRST_ROUND', slotKind: 'ROUND_OF_16', weekNumber: null, name: 'First Round',
    startsAt: null, endsAt: null, status: 'SCHEDULED', statusSetAt: null, allowedStatusMoves: [], seriesFormat: 'SINGLE_GAME', seriesGames: 1, pairing: 'FIXED',
    isTestData: false, label: null, window: null, sportEventId: null, placedByWindow: true, placedByConfirmedGames: false, windowRefusal: null, needsDates: true, bracketSeatCount: 0, event: null, openFindingCount: 0, ...overrides,
  };
}

function seasonWith(slots: Slot[]): SportLeagueSeasonDto {
  return {
    id: 's2028', name: '2028', championshipYear: 2028, startsAt: '2027-08-01T00:00:00.000Z', endsAt: '2028-01-31T23:59:59.999Z',
    isCurrent: true, providerMappings: [], slotsNeedingDates: 0, scheduleState: null,
    phases: [{ id: 'p-post', phase: 'POSTSEASON', isSynced: true, status: 'SCHEDULED', isOver: false, competitions: [{
      id: 'sc-cfp', sportLeagueCompetitionId: 'c-cfp', code: 'CFP', orderIndex: 1, status: 'SCHEDULED', championParticipantId: null, championName: null, slots, slotsNeedingDates: 0,
    }] }],
  };
}

function renderSection(slots: Slot[]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter><LeagueStructureSeasonSlotsSection seasons={[seasonWith(slots)]} sportLeagueId="league-1" timeZone={ZONE} /></MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openSlot(id: string) {
  await userEvent.click(within(screen.getByTestId(`root-admin-league-structure-season-slot-${id}`)).getByRole('button', { name: /open/i }));
  return screen.findByTestId(DIALOG);
}

beforeEach(() => {
  setWindowMock.mockReset();
});

describe('A Season slot opened from the Season slots', () => {
  it('reads in full, says a date-window slot\'s window is not set yet, and offers Change window', async () => {
    renderSection([slot('first')]);

    const dialog = await openSlot('first');

    expect(within(dialog).getByTestId(`${DIALOG}-slot`)).toHaveTextContent('First Round');
    expect(within(dialog).getByTestId(`${DIALOG}-season`)).toHaveTextContent('2028');
    expect(within(dialog).getByTestId(`${DIALOG}-competition`)).toHaveTextContent('CFP');
    expect(within(dialog).getByTestId(`${DIALOG}-window`)).toHaveTextContent('Not set yet');
    expect(within(dialog).getByRole('button', { name: 'Change window' })).toBeInTheDocument();
  });

  it('shows a slot not placed by date window with no window and no Change window', async () => {
    renderSection([slot('bowl', { name: 'Rose Bowl', placedByWindow: false, placedByConfirmedGames: true, windowRefusal: null, needsDates: false })]);

    const dialog = await openSlot('bowl');

    expect(within(dialog).getByTestId(`${DIALOG}-window`)).toHaveTextContent('None: not placed by date window');
    expect(within(dialog).queryByRole('button', { name: 'Change window' })).not.toBeInTheDocument();
  });

  it('shows a set window with its status and starts Change window from it', async () => {
    renderSection([slot('final', { name: 'Final', window: { startsAt: '2028-01-19T00:00:00.000Z', endsAt: '2028-01-21T00:00:00.000Z', status: 'TENTATIVE' } })]);

    const dialog = await openSlot('final');
    expect(within(dialog).getByTestId(`${DIALOG}-window`)).toHaveTextContent('Tentative');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change window' }));

    expect(within(dialog).getByTestId(`${DIALOG}-window-status`)).toHaveValue('TENTATIVE');
    expect(dateTimeLocalValueToIso(within(dialog).getByTestId<HTMLInputElement>(`${DIALOG}-window-starts`).value, ZONE)).toBe('2028-01-19T00:00:00.000Z');
    expect(within(dialog).getByTestId<HTMLInputElement>(`${DIALOG}-window-starts`).value).toBe('2028-01-18T18:00');
    expect(within(dialog).getByRole('button', { name: 'Save window' })).toBeDisabled();
  });

  it('saves the typed window and status as the league\'s wall clock, then shows the slot again', async () => {
    setWindowMock.mockImplementation(() => ({ data: { seasonSlotId: 'first', window: { startsAt: '2027-12-18T15:00:00.000Z', endsAt: '2027-12-21T15:00:00.000Z', status: 'CONFIRMED' } } }));
    renderSection([slot('first')]);

    const dialog = await openSlot('first');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change window' }));
    fireEvent.change(within(dialog).getByTestId(`${DIALOG}-window-starts`), { target: { value: '2027-12-18T10:00' } });
    fireEvent.change(within(dialog).getByTestId(`${DIALOG}-window-ends`), { target: { value: '2027-12-21T10:00' } });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Save window' })).toBeEnabled());
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save window' }));

    await waitFor(() => expect(setWindowMock).toHaveBeenCalledTimes(1));
    expect(setWindowMock.mock.calls[0]?.[0]).toMatchObject({
      path: { seasonSlotId: 'first' },
      body: { startsAt: '2027-12-18T16:00:00.000Z', endsAt: '2027-12-21T16:00:00.000Z', status: 'CONFIRMED' },
    });
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: 'Save window' })).not.toBeInTheDocument());
  });

  it('shows the API\'s refusal of a window that does not end after it starts, and stays in the form', async () => {
    setWindowMock.mockImplementation(() => ({ error: { error: { code: 'SEASON_SLOT_WINDOW_INVALID', kind: 'VALIDATION', message: 'A slot\'s window must end after it starts.' } }, response: { status: 422 } }));
    renderSection([slot('first')]);

    const dialog = await openSlot('first');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change window' }));
    fireEvent.change(within(dialog).getByTestId(`${DIALOG}-window-starts`), { target: { value: '2027-12-21T10:00' } });
    fireEvent.change(within(dialog).getByTestId(`${DIALOG}-window-ends`), { target: { value: '2027-12-18T10:00' } });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Save window' })).toBeEnabled());
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save window' }));

    expect(await within(dialog).findByText('The window must end after it starts.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Save window' })).toBeInTheDocument();
  });

  it('asks for both ends of the window before it can be saved', async () => {
    renderSection([slot('first')]);

    const dialog = await openSlot('first');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change window' }));
    fireEvent.change(within(dialog).getByTestId(`${DIALOG}-window-starts`), { target: { value: '2027-12-18T10:00' } });

    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Save window' })).toBeDisabled());
    expect(setWindowMock).not.toHaveBeenCalled();
  });
});
