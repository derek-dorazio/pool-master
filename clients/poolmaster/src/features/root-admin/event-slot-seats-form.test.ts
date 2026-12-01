import { describe, expect, it } from 'vitest';
import type { SlotBracketSeatsDto } from '@/lib/api';
import { seatChanges, seatLabel, seatsFilledText, seatValuesOf } from './event-slot-seats-form';

const seats: SlotBracketSeatsDto = {
  seasonSlotId: 'sf',
  editable: true,
  groups: [{ id: 'west', name: 'West', choices: ['row-a', 'row-b'] }],
  seats: [
    { id: 'seat-1', seedGroupId: 'west', seed: 1, matchNumber: 1, filled: true, sportEventParticipantId: 'row-a' },
    { id: 'seat-2', seedGroupId: 'west', seed: 2, matchNumber: 1, filled: false, sportEventParticipantId: null },
  ],
};

describe('the slot seats form', () => {
  it('labels a seat by its group and seed, and by its seed alone when its group is unknown', () => {
    expect(seatLabel(seats.seats[0], seats.groups[0])).toBe('West 1');
    expect(seatLabel(seats.seats[1], undefined)).toBe('Seed 2');
  });

  it('starts each seat at its team\'s field row, blank while empty', () => {
    expect(seatValuesOf(seats)).toEqual({ 'seat-1': 'row-a', 'seat-2': '' });
  });

  it('sends only the seats whose choice changed, a blanked seat as empty', () => {
    const current = seatValuesOf(seats);
    expect(seatChanges({ 'seat-1': '', 'seat-2': 'row-b' }, current)).toEqual([
      { seatId: 'seat-1', sportEventParticipantId: null },
      { seatId: 'seat-2', sportEventParticipantId: 'row-b' },
    ]);
    expect(seatChanges(current, current)).toEqual([]);
  });

  it('says how many of the slot\'s seats hold a team', () => {
    expect(seatsFilledText(seats)).toBe('1 of 2 set');
  });
});
