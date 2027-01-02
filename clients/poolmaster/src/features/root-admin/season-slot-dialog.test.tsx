import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { chooseSlotAction, competition, phase, renderSeasonSlots, season, slot, type Slot } from './test/season-slot-fixtures';

// A Season slot's date window, set from its row's menu where the league's provider places it by window.

const { listSeasonsMock, setWindowMock } = vi.hoisted(() => ({ listSeasonsMock: vi.fn(), setWindowMock: vi.fn() }));
bindApiMocks({ listSportLeagueSeasons: listSeasonsMock, setSeasonSlotWindow: setWindowMock });

const FORM = 'root-admin-season-slot';

async function openWindow(window: Slot['window']) {
  listSeasonsMock.mockImplementation(() => ({ data: { seasons: [season('s2028', 2028, {
    isCurrent: true,
    phases: [phase('POSTSEASON', [competition('CFP', [slot('first', { slotKind: 'ROUND_OF_16', weekNumber: null, name: 'First Round', placedByWindow: true, windowRefusal: null, window })])])],
  })] } }));
  renderSeasonSlots();
  await chooseSlotAction('first', 'window');
  return screen.findByTestId(`${FORM}-dialog`);
}

const type = (field: string, value: string) => fireEvent.change(screen.getByTestId(`${FORM}-${field}`), { target: { value } });
const save = () => screen.getByTestId(`${FORM}-save`);

beforeEach(() => [listSeasonsMock, setWindowMock].forEach((mock) => mock.mockReset()));

describe('A Season slot\'s date window', () => {
  it('shows the window as the league\'s wall clock with its status, and nothing to save until it changes', async () => {
    const dialog = await openWindow({ startsAt: '2028-01-19T00:00:00.000Z', endsAt: '2028-01-21T00:00:00.000Z', status: 'TENTATIVE' });

    expect(within(dialog).getByRole('heading', { name: 'First Round: window' })).toBeInTheDocument();
    expect(screen.getByTestId(`${FORM}-startsAt`)).toHaveValue('2028-01-18T18:00');
    expect(screen.getByTestId(`${FORM}-endsAt`)).toHaveValue('2028-01-20T18:00');
    expect(screen.getByTestId(`${FORM}-status`)).toHaveValue('TENTATIVE');
    expect(within(dialog).getAllByText('CT')).toHaveLength(2);
    expect(save()).toBeDisabled();
  });

  it('saves a first window typed on the league\'s wall clock as confirmed, then closes and reads the Seasons again', async () => {
    setWindowMock.mockImplementation(() => ({ data: { seasonSlotId: 'first', window: { startsAt: '2027-12-18T16:00:00.000Z', endsAt: '2027-12-21T16:00:00.000Z', status: 'CONFIRMED' } } }));
    await openWindow(null);

    type('startsAt', '2027-12-18T10:00');
    type('endsAt', '2027-12-21T10:00');
    await userEvent.click(save());

    await waitFor(() => expect(setWindowMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { seasonSlotId: 'first' },
      body: { startsAt: '2027-12-18T16:00:00.000Z', endsAt: '2027-12-21T16:00:00.000Z', status: 'CONFIRMED' },
    })));
    await waitFor(() => expect(screen.queryByTestId(`${FORM}-dialog`)).not.toBeInTheDocument());
    expect(listSeasonsMock).toHaveBeenCalledTimes(2);
  });

  it('asks for both ends of the window', async () => {
    await openWindow(null);

    type('startsAt', '2027-12-18T10:00');
    await userEvent.click(save());

    expect(await screen.findByText('To is required.')).toBeInTheDocument();
    expect(setWindowMock).not.toHaveBeenCalled();
  });

  it('stays open with the API\'s words for a window that ends before it starts', async () => {
    setWindowMock.mockImplementation(() => ({ error: { error: { code: 'SEASON_SLOT_WINDOW_INVALID', kind: 'VALIDATION', message: 'A slot\'s window must end after it starts.' } }, response: { status: 422 } }));
    const dialog = await openWindow(null);

    type('startsAt', '2027-12-21T10:00');
    type('endsAt', '2027-12-18T10:00');
    await userEvent.click(save());

    expect(await within(dialog).findByText('The window must end after it starts.')).toBeInTheDocument();
    expect(screen.getByTestId(`${FORM}-startsAt`)).toHaveValue('2027-12-21T10:00');
  });
});
