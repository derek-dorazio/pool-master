import { describe, expect, it } from 'vitest';
import type { SeasonSlotBracketSeatsDto } from '@/lib/api';
import { seatChanges, seatLabel, seatsFilledText, seatValuesOf } from './season-slot-seats-form';

const seats: SeasonSlotBracketSeatsDto = {
  seasonSlotId: 'sf',
  editable: true,
  groups: [{ id: 'west', name: 'West', conferenceId: 'conf-west' }],
  teams: [{ participantId: 'owls', name: 'Owls' }, { participantId: 'hawks', name: 'Hawks' }],
  seats: [
    { id: 'seat-1', seedGroupId: 'west', seed: 1, matchNumber: 1, participantId: 'owls' },
    { id: 'seat-2', seedGroupId: 'west', seed: 2, matchNumber: 1, participantId: null },
  ],
  providerSeeds: 'NOT_SENT',
};

describe('the Season slot seats form', () => {
  it('labels a seat by its group and seed, and by its seed alone when its group is unknown', () => {
    expect(seatLabel(seats.seats[0], seats.groups[0])).toBe('West 1');
    expect(seatLabel(seats.seats[1], undefined)).toBe('Seed 2');
  });

  it('starts each seat at its team, blank while empty', () => {
    expect(seatValuesOf(seats)).toEqual({ 'seat-1': 'owls', 'seat-2': '' });
  });

  it('sends only the seats whose choice changed, a blanked seat as empty', () => {
    const current = seatValuesOf(seats);
    expect(seatChanges({ 'seat-1': '', 'seat-2': 'hawks' }, current)).toEqual([
      { seatId: 'seat-1', participantId: null },
      { seatId: 'seat-2', participantId: 'hawks' },
    ]);
    expect(seatChanges(current, current)).toEqual([]);
  });

  it('says how many of the slot\'s seats hold a team', () => {
    expect(seatsFilledText(seats)).toBe('1 of 2 set');
  });
});
