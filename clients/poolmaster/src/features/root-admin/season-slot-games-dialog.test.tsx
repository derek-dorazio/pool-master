import { screen, waitFor, within } from '@testing-library/react';
import { useQuery } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SeasonSlotGamesDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { chooseSlotAction, competition, phase, renderSeasonSlots, season, slot } from './test/season-slot-fixtures';
import { seasonSlotGamesQueryOptions } from './use-sport-event';
import { useSyncFindingCountsQuery } from './use-sync-findings';

// Confirming a bowl or title-game slot's feed games from its row's menu on the Season tab (#2375).

const { countFindingsMock, getGamesMock, listSeasonsMock, setGamesMock } = vi.hoisted(() => ({ countFindingsMock: vi.fn(), getGamesMock: vi.fn(), listSeasonsMock: vi.fn(), setGamesMock: vi.fn() }));
bindApiMocks({ countProviderSyncFindings: countFindingsMock, getSeasonSlotGames: getGamesMock, listSportLeagueSeasons: listSeasonsMock, setSeasonSlotGames: setGamesMock });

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

/** On-screen readers of what a save makes stale: Manage's bar counts the findings, and another dialog may hold the games. */
function FindingsCount() {
  return <span>{useSyncFindingCountsQuery().data}</span>;
}
function SlotGamesReader() {
  return <span>{useQuery(seasonSlotGamesQueryOptions(BOWL_ID)).data?.seasonSlotId}</span>;
}

async function openGames(read?: SeasonSlotGamesDto, beside?: ReactNode) {
  if (read !== undefined) getGamesMock.mockImplementation(() => ({ data: { slot: read } }));
  listSeasonsMock.mockImplementation(() => ({ data: { seasons: [season('s2026', 2026, {
    isCurrent: true, phases: [phase('POSTSEASON', [competition('BOWLS', [slot(BOWL_ID, { slotKind: 'TOURNAMENT', weekNumber: null, name: 'Rose Bowl', placedByConfirmedGames: true })])])],
  })] } }));
  renderSeasonSlots(beside);
  await chooseSlotAction(BOWL_ID, 'games');
}
const dialog = () => screen.findByTestId(`${FORM}-dialog`);
const save = () => screen.getByTestId(`${FORM}-save`);

beforeEach(() => [countFindingsMock, getGamesMock, listSeasonsMock, setGamesMock].forEach((mock) => mock.mockReset()));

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

  it('shows a locked slot its own games, says why, and offers nothing to tick or save', async () => {
    await openGames(games({ editable: false }));

    const shown = await dialog();
    expect(await within(shown).findByText(/These games are locked/)).toBeInTheDocument();
    expect(screen.getByTestId(`${FORM}-gameIds`)).toHaveTextContent('Owls vs t-2');
    expect(shown).not.toHaveTextContent('Hawks');
    expect(within(shown).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it('says why where a locked slot holds no games', async () => {
    await openGames(games({ editable: false, games: [] }));
    expect(await within(await dialog()).findByText(/These games are locked/)).toBeInTheDocument();
  });

  it('says the provider lists no games without a place when it lists none, and closes', async () => {
    await openGames(games({ games: [] }));

    expect(await within(await dialog()).findByText('The provider lists no games without a place for this Season.')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId(`${FORM}-dialog`)).not.toBeInTheDocument());
  });

  it('opens at once and says it is loading inside, then hands the keyboard back to the row\'s menu on closing the form', async () => {
    let answer: (value: unknown) => void = () => undefined;
    getGamesMock.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await openGames();

    const waiting = await screen.findByRole('dialog', { name: 'Rose Bowl: games' });
    expect(within(waiting).getByText('Loading the slot\'s games from the provider...')).toBeInTheDocument();

    answer({ data: { slot: games() } });
    await dialog();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId(`root-admin-league-season-slot-${BOWL_ID}-actions`)).toHaveFocus());
  });

  it('says inside the dialog that the read failed, and Try again there shows the games', async () => {
    getGamesMock.mockImplementation(() => ({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'No.' } }, response: { status: 500 } }));
    await openGames();

    const waiting = await screen.findByRole('dialog', { name: 'Rose Bowl: games' });
    expect(await within(waiting).findByText(/We could not load the slot's games from the provider\./)).toBeInTheDocument();
    getGamesMock.mockImplementation(() => ({ data: { slot: games() } }));
    await userEvent.click(within(waiting).getByRole('button', { name: 'Try again' }));

    expect(within(await dialog()).getByRole('checkbox', { name: /Owls/ })).toBeChecked();
  });

  it('reads the games and the findings again once a save lands', async () => {
    setGamesMock.mockImplementation(() => ({ data: { slot: games() } }));
    countFindingsMock.mockImplementation(() => ({ data: { all: 3, needsAction: 3 } }));
    await openGames(games(), <><FindingsCount /><SlotGamesReader /></>);
    const form = await dialog();
    await waitFor(() => expect(countFindingsMock).toHaveBeenCalledTimes(1));
    const readsBefore = getGamesMock.mock.calls.length;

    await userEvent.click(within(form).getByRole('checkbox', { name: /Wolves/ }));
    await userEvent.click(save());

    await waitFor(() => expect(countFindingsMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(getGamesMock.mock.calls.length).toBeGreaterThan(readsBefore));
  });
});
