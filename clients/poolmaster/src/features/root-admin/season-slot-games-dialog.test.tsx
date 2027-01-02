import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SeasonSlotGamesDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { chooseSlotAction, competition, phase, renderSeasonSlots, season, slot } from './test/season-slot-fixtures';

// Confirming a bowl or title-game slot's feed games from its row's menu on the Season tab (#2375).

const { getGamesMock, listSeasonsMock, setGamesMock } = vi.hoisted(() => ({ getGamesMock: vi.fn(), listSeasonsMock: vi.fn(), setGamesMock: vi.fn() }));
bindApiMocks({ getSeasonSlotGames: getGamesMock, listSportLeagueSeasons: listSeasonsMock, setSeasonSlotGames: setGamesMock });

const FORM = 'root-admin-season-slot-games';
const BOWL_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';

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

async function openGames(read?: SeasonSlotGamesDto) {
  if (read !== undefined) getGamesMock.mockImplementation(() => ({ data: { slot: read } }));
  listSeasonsMock.mockImplementation(() => ({ data: { seasons: [season('s2026', 2026, {
    isCurrent: true, phases: [phase('POSTSEASON', [competition('BOWLS', [slot(BOWL_ID, { slotKind: 'TOURNAMENT', weekNumber: null, name: 'Rose Bowl', placedByConfirmedGames: true })])])],
  })] } }));
  renderSeasonSlots();
  await chooseSlotAction(BOWL_ID, 'games');
}
const dialog = () => screen.findByTestId(`${FORM}-dialog`);
const save = () => screen.getByTestId(`${FORM}-save`);

beforeEach(() => [getGamesMock, listSeasonsMock, setGamesMock].forEach((mock) => mock.mockReset()));

describe('A Season slot\'s confirmed games', () => {
  it('ticks the slot\'s own games, says which are proposed or on another slot, and saves the ticked list then closes', async () => {
    setGamesMock.mockImplementation(() => ({ data: { slot: games() } }));
    await openGames(games());

    const form = await dialog();
    expect(within(form).getByRole('checkbox', { name: /Owls vs t-2 · proposed$/ })).toBeChecked();
    expect(within(form).getByRole('checkbox', { name: /Hawks vs Bears · on another slot$/ })).not.toBeChecked();
    expect(within(form).getByRole('checkbox', { name: /12\/20\/2026.* · Wolves vs Foxes$/ })).not.toBeChecked();
    expect(save()).toBeDisabled();

    await userEvent.click(within(form).getByRole('checkbox', { name: /Hawks/ }));
    await userEvent.click(within(form).getByRole('checkbox', { name: /Owls/ }));
    await userEvent.click(within(form).getByRole('checkbox', { name: /Wolves/ }));
    await userEvent.click(save());

    await waitFor(() => expect(setGamesMock).toHaveBeenCalledWith(expect.objectContaining({ path: { seasonSlotId: BOWL_ID }, body: { gameIds: ['g-sugar', 'g-free'] } })));
    await waitFor(() => expect(screen.queryByTestId(`${FORM}-dialog`)).not.toBeInTheDocument());
  });

  it('takes every game off the slot when none is left ticked', async () => {
    setGamesMock.mockImplementation(() => ({ data: { slot: games() } }));
    await openGames(games());

    await userEvent.click(within(await dialog()).getByRole('checkbox', { name: /Owls/ }));
    await userEvent.click(save());

    await waitFor(() => expect(setGamesMock).toHaveBeenCalledWith(expect.objectContaining({ body: { gameIds: [] } })));
  });

  it('stays open with the API\'s words when a save is refused', async () => {
    setGamesMock.mockImplementation(() => ({ error: { error: { code: 'SPORT_EVENT_GAMES_LOCKED', kind: 'CONFLICT', message: 'Sport event event-1 is released.' } }, response: { status: 409 } }));
    await openGames(games());

    const form = await dialog();
    await userEvent.click(within(form).getByRole('checkbox', { name: /Wolves/ }));
    await userEvent.click(save());

    expect(await within(form).findByText('This event has been released, so its games are locked.')).toBeInTheDocument();
  });

  it('shows a locked slot its own games to read, says why, and offers nothing to tick or save', async () => {
    await openGames(games({ editable: false }));

    const shown = await dialog();
    expect(shown).toHaveTextContent('These games are locked');
    expect(within(shown).getByTestId(`${FORM}-held`)).toHaveTextContent('Owls vs t-2');
    expect(shown).not.toHaveTextContent('Hawks');
    expect(within(shown).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByTestId(`${FORM}-save`)).not.toBeInTheDocument();
  });

  it('says the provider lists no games without a place when it lists none, and closes', async () => {
    await openGames(games({ games: [] }));

    expect(await dialog()).toHaveTextContent('The provider lists no games without a place for this Season.');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId(`${FORM}-dialog`)).not.toBeInTheDocument());
  });

  it('shows the read\'s failure in place of the dialog', async () => {
    getGamesMock.mockImplementation(() => ({ error: { error: { code: 'SEASON_SLOT_NOT_FOUND', kind: 'NOT_FOUND', message: 'Season slot was not found.' } }, response: { status: 404 } }));
    await openGames();

    expect(await screen.findByTestId(`${FORM}-error`)).toHaveTextContent('We could not load the slot\'s games from the provider.');
  });
});
