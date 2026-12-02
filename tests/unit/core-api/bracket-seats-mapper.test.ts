/**
 * The Season slot bracket seats mapper (#2182, #2053): a Season slot's seats and seed groups reach
 * the seats dialog as the service read them, each choice a Season team, an empty seat with no team.
 */
import { expect } from '@jest/globals';
import { ProviderPlayoffSeeds } from '@poolmaster/shared/domain';
import { toSeasonSlotBracketSeatsDto } from '../../../packages/core-api/src/mappers/bracket-seats.mapper';

describe('toSeasonSlotBracketSeatsDto', () => {
  it('maps a slot\'s groups with their Season team choices, its seats, a filled seat with its team and an empty one with none, and whether its provider sends seeds', () => {
    const dto = {
      seasonSlotId: 'sf',
      editable: true,
      groups: [{ id: 'west', name: 'West', conferenceId: 'conf-west' }],
      teams: [{ participantId: 'team-a', name: 'A' }, { participantId: 'team-b', name: 'B' }],
      seats: [
        { id: 'seat-1', seedGroupId: 'west', seed: 1, matchNumber: 1, participantId: 'team-a' },
        { id: 'seat-2', seedGroupId: 'west', seed: 2, matchNumber: null, participantId: null },
      ],
      providerSeeds: ProviderPlayoffSeeds.SENT,
    };

    // The event playing the slot is the server's own: the dialog reads the seats, not the event.
    expect(toSeasonSlotBracketSeatsDto({ ...dto, sportEventId: 'event-1' })).toEqual(dto);
  });
});
