import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { SportLeagueSeasonDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { chooseSlotAction, competition, phase, renderSeasonSlots, season, slot } from './test/season-slot-fixtures';
import { useSyncFindingCountsQuery } from './use-sync-findings';

// A Season slot's bracket seeds, set from its row's menu on the Season tab.

const { countFindingsMock, getSeatsMock, listSeasonsMock, loadSeedsMock, setSeatsMock } = vi.hoisted(() => ({
  countFindingsMock: vi.fn(), getSeatsMock: vi.fn(), listSeasonsMock: vi.fn(), loadSeedsMock: vi.fn(), setSeatsMock: vi.fn(),
}));
bindApiMocks({
  countProviderSyncFindings: countFindingsMock, getSeasonSlotBracketSeats: getSeatsMock, listSportLeagueSeasons: listSeasonsMock,
  loadSeasonSlotProviderSeeds: loadSeedsMock, setSeasonSlotBracketSeats: setSeatsMock,
});

/** Anything on screen that shows the Findings count, as Manage's bar does: it stands in for the bar here. */
function FindingsCount() {
  const counts = useSyncFindingCountsQuery();
  return <span data-testid="root-admin-findings-tab-open">{counts.data}</span>;
}

function showSeason(shown: SportLeagueSeasonDto, beside?: ReactNode) {
  listSeasonsMock.mockImplementation(() => ({ data: { seasons: [shown] } }));
  renderSeasonSlots(beside);
}

describe('A Season slot\'s seeds', () => {
  const seeded = season('s2026', 2026, {
    isCurrent: true,
    phases: [phase('POSTSEASON', [competition('PLAYOFFS', [
      slot('round-1', { key: 'ROUND_1', slotKind: 'QUARTERFINAL', weekNumber: null, bracketSeatCount: 2 }),
      slot('final', { key: 'FINAL', slotKind: 'FINAL', weekNumber: null }),
    ])])],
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
    bracketGames: [],
    bracketUnreadableSlot: null,
  };

  it('offers Seeds only on a slot with bracket seats, and sets a seat to one of the Season\'s teams its group allows before any event exists', async () => {
    getSeatsMock.mockImplementation(() => ({ data: { slot: seats } }));
    setSeatsMock.mockImplementation(() => ({ data: { slot: seats } }));
    showSeason(seeded);

    expect(await screen.findByTestId('root-admin-league-season-slot-final')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-league-season-slot-final-actions')).not.toBeInTheDocument();
    await chooseSlotAction('round-1', 'seeds');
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

  it('opens at once, says inside that the seeds did not load, and Try again there shows the seats', async () => {
    getSeatsMock.mockImplementation(() => ({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'No.' } }, response: { status: 500 } }));
    showSeason(seeded);

    await chooseSlotAction('round-1', 'seeds');
    const dialog = await screen.findByRole('dialog', { name: 'Quarterfinal · Seeds' });
    expect(await within(dialog).findByText(/We could not load the seeds\./)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Save seeds' })).toBeDisabled();

    getSeatsMock.mockImplementation(() => ({ data: { slot: seats } }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await within(dialog).findByTestId('root-admin-season-slot-seats-dialog-seat-seat-1')).toHaveValue('');

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByTestId('root-admin-league-season-slot-round-1-actions')).toHaveFocus());
  });

  it('sets a seat whose group the Season sets with a group picked beside its team, and gives a seat with a fixed group no group field', async () => {
    const third = { id: 'seat-3', seedGroupId: null, groupSetPerSeason: true, seed: 3, matchNumber: 2, participantId: null, choices: [{ participantId: 'p-hawks', name: 'Hawks' }], groupChoices: [] };
    const withThird = { ...seats, seats: [...seats.seats, third] };
    getSeatsMock.mockImplementation(() => ({ data: { slot: withThird } }));
    setSeatsMock.mockImplementation(() => ({ data: { slot: withThird } }));
    showSeason(seeded);

    await chooseSlotAction('round-1', 'seeds');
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
    showSeason(seeded, <FindingsCount />);
    await waitFor(() => expect(countFindingsMock).toHaveBeenCalledTimes(1));

    await chooseSlotAction('round-1', 'seeds');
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
    showSeason(seeded);

    await chooseSlotAction('round-1', 'seeds');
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
    showSeason(seeded);

    await chooseSlotAction('round-1', 'seeds');
    const dialog = await screen.findByTestId('root-admin-season-slot-seats-dialog');
    await userEvent.click(within(dialog).getByTestId('root-admin-season-slot-seats-dialog-load-provider-seeds'));

    expect(await within(dialog).findByText('The provider refused this league.')).toBeInTheDocument();
  });

  it('shows a released slot\'s seats read-only, with no seat to change, no seeds to load and nothing to save, and closes on Escape', async () => {
    getSeatsMock.mockImplementation(() => ({ data: { slot: { ...seats, editable: false, providerSeeds: 'SENT' } } }));
    const released = { ...seeded, phases: seeded.phases.map((each) => ({ ...each, competitions: each.competitions.map((played) => ({ ...played, slots: played.slots.map((one) => ({ ...one, sportEventId: 'event-1' })) })) })) };
    showSeason(released);

    await chooseSlotAction('round-1', 'seeds');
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
    const released = { ...seeded, phases: seeded.phases.map((each) => ({ ...each, competitions: each.competitions.map((played) => ({ ...played, slots: played.slots.map((one) => ({ ...one, sportEventId: 'event-1' })) })) })) };
    showSeason(released);

    await chooseSlotAction('round-1', 'seeds');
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
    showSeason(seeded);

    await chooseSlotAction('round-1', 'seeds');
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
    showSeason(seeded);

    await chooseSlotAction('round-1', 'seeds');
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
    showSeason(seeded);

    await chooseSlotAction('round-1', 'seeds');

    expect(await screen.findByTestId('root-admin-season-slot-seeds-error')).toHaveTextContent('We could not load the seeds.');
  });
});
