/**
 * The slot bracket seats mapper (#2182): a slot's seats and seed groups reach the slot dialog as
 * the service read them, an empty seat as unfilled with no field row.
 */
import { expect } from '@jest/globals';
import { toSlotBracketSeatsDto } from '../../../packages/core-api/src/mappers/bracket-seats.mapper';

describe('toSlotBracketSeatsDto', () => {
  it('maps a slot\'s groups with their choices and its seats, a filled seat with its field row and an empty one with none', () => {
    expect(toSlotBracketSeatsDto({
      seasonSlotId: 'sf',
      editable: true,
      groups: [{ id: 'west', name: 'West', choices: ['row-a', 'row-b'] }],
      seats: [
        { id: 'seat-1', seedGroupId: 'west', seed: 1, matchNumber: 1, filled: true, sportEventParticipantId: 'row-a' },
        { id: 'seat-2', seedGroupId: 'west', seed: 2, matchNumber: null, filled: false, sportEventParticipantId: null },
      ],
    })).toEqual({
      seasonSlotId: 'sf',
      editable: true,
      groups: [{ id: 'west', name: 'West', choices: ['row-a', 'row-b'] }],
      seats: [
        { id: 'seat-1', seedGroupId: 'west', seed: 1, matchNumber: 1, filled: true, sportEventParticipantId: 'row-a' },
        { id: 'seat-2', seedGroupId: 'west', seed: 2, matchNumber: null, filled: false, sportEventParticipantId: null },
      ],
    });
  });
});
