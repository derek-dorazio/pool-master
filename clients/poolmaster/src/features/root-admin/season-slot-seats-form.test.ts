import { describe, expect, it } from 'vitest';
import type { SeasonSlotBracketSeatsDto } from '@/lib/api';
import { groupNameChanges, groupNameValuesOf, namedGroupsOf, seatChanges, seatGroupValuesOf, seatLabel, seatsFilledText, seatValuesOf } from './season-slot-seats-form';

const seats: SeasonSlotBracketSeatsDto = {
  seasonSlotId: 'sf',
  editable: true,
  namesEditable: true,
  groups: [
    { id: 'west', code: 'WEST', name: 'West', conferenceId: 'conf-west', namedPerSeason: false, seasonName: null, shownName: 'West' },
    { id: 'region-1', code: 'REGION_1', name: 'Region 1', conferenceId: null, namedPerSeason: true, seasonName: 'South', shownName: 'South' },
    { id: 'region-2', code: 'REGION_2', name: 'Region 2', conferenceId: null, namedPerSeason: true, seasonName: null, shownName: 'Region 2' },
  ],
  teams: [{ participantId: 'owls', name: 'Owls' }, { participantId: 'hawks', name: 'Hawks' }],
  seats: [
    { id: 'seat-1', seedGroupId: 'west', groupSetPerSeason: false, seed: 1, matchNumber: 1, startingSideNumber: 1, participantId: 'owls', choices: [{ participantId: 'owls', name: 'Owls' }, { participantId: 'hawks', name: 'Hawks' }], groupChoices: [] },
    { id: 'seat-2', seedGroupId: 'west', groupSetPerSeason: false, seed: 2, matchNumber: 1, startingSideNumber: 2, participantId: null, choices: [{ participantId: 'hawks', name: 'Hawks' }], groupChoices: [] },
  ],
  playInLinks: [],
  providerSeeds: 'NOT_SENT',
  bracketGames: [],
  bracketUnreadableSlot: null,
};

describe('the Season slot seats form', () => {
  it('labels a seat by the name the API shows for its group and its seed, and by its seed alone when its group is unknown', () => {
    expect(seatLabel(seats.seats[0], seats.groups[0])).toBe('West 1');
    expect(seatLabel(seats.seats[0], seats.groups[1])).toBe('South 1');
    expect(seatLabel(seats.seats[1], undefined)).toBe('Seed 2');
  });

  it('labels a play-in seat with no seed line by its game and side', () => {
    expect(seatLabel({ id: 'seat-3', seedGroupId: null, groupSetPerSeason: false, seed: null, matchNumber: 2, startingSideNumber: 1, participantId: null, choices: [], groupChoices: [] }, undefined)).toBe('Game 2 · side 1');
  });

  it('starts each seat at its team, blank while empty', () => {
    expect(seatValuesOf(seats)).toEqual({ 'seat-1': 'owls', 'seat-2': '' });
  });

  it('sends only the seats whose choice changed, a blanked seat as empty', () => {
    const current = seatValuesOf(seats);
    expect(seatChanges({ 'seat-1': '', 'seat-2': 'hawks' }, current, {}, {})).toEqual([
      { seatId: 'seat-1', participantId: null },
      { seatId: 'seat-2', participantId: 'hawks' },
    ]);
    expect(seatChanges(current, current, {}, {})).toEqual([]);
  });

  it('starts a seat whose group the Season sets at its group, blank while unset, and gives other seats no group field', () => {
    const withThird = { ...seats, seats: [...seats.seats, { id: 'seat-3', seedGroupId: null, groupSetPerSeason: true, seed: 3, matchNumber: 2, startingSideNumber: 1, participantId: null, choices: [], groupChoices: [] }] };
    expect(seatGroupValuesOf(withThird)).toEqual({ 'seat-3': '' });
  });

  it('sends a seat whose group the Season sets with its group beside its team when either changes, and nothing when neither does', () => {
    const current = { 'seat-3': '' };
    const currentGroups = { 'seat-3': '' };
    expect(seatChanges({ 'seat-3': 'hawks' }, current, { 'seat-3': 'west' }, currentGroups)).toEqual([{ seatId: 'seat-3', participantId: 'hawks', seedGroupId: 'west' }]);
    expect(seatChanges({ 'seat-3': 'hawks' }, { 'seat-3': 'hawks' }, { 'seat-3': 'region-1' }, { 'seat-3': 'west' })).toEqual([{ seatId: 'seat-3', participantId: 'hawks', seedGroupId: 'region-1' }]);
    expect(seatChanges({ 'seat-3': '' }, { 'seat-3': 'hawks' }, { 'seat-3': '' }, { 'seat-3': 'west' })).toEqual([{ seatId: 'seat-3', participantId: null, seedGroupId: null }]);
    expect(seatChanges(current, current, currentGroups, currentGroups)).toEqual([]);
  });

  it('says how many of the slot\'s seats hold a team', () => {
    expect(seatsFilledText(seats)).toBe('1 of 2 set');
  });

  it('offers a name field only for the groups named each Season, starting each at its name this Season, blank while unset', () => {
    expect(namedGroupsOf(seats).map((group) => group.id)).toEqual(['region-1', 'region-2']);
    expect(groupNameValuesOf(seats)).toEqual({ 'region-1': 'South', 'region-2': '' });
  });

  it('sends only the names that changed, trimmed, and a blanked name as cleared', () => {
    const current = groupNameValuesOf(seats);
    expect(groupNameChanges({ 'region-1': '', 'region-2': '  East ' }, current)).toEqual([
      { seedGroupId: 'region-1', name: null },
      { seedGroupId: 'region-2', name: 'East' },
    ]);
    expect(groupNameChanges({ 'region-1': 'South ', 'region-2': '' }, current)).toEqual([]);
  });
});
