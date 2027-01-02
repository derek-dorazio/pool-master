/**
 * The Season slot bracket seats mapper (#2182, #2053): a Season slot's seats and seed groups reach
 * the seats dialog as the service read them, each choice a Season team, an empty seat with no team.
 */
import { expect } from '@jest/globals';
import { PlayInLinkTargetKind, PlayInOutcome, ProviderPlayoffSeeds } from '@poolmaster/shared/domain';
import { toSeasonSeedGroupListResponse, toSeasonSlotBracketSeatsDto } from '../../../packages/core-api/src/mappers/bracket-seats.mapper';

describe('toSeasonSlotBracketSeatsDto', () => {
  it('maps a slot\'s groups with their Season team choices, its seats, a filled seat with its team and an empty one with none, a seat whose group the Season sets, and whether its provider sends seeds', () => {
    const dto = {
      seasonSlotId: 'sf',
      editable: true,
      // Its own value: the names stay open after release, when the seats do not.
      namesEditable: false,
      groups: [{ id: 'west', code: 'WEST', name: 'West', conferenceId: 'conf-west', namedPerSeason: false, seasonName: null }],
      teams: [{ participantId: 'team-a', name: 'A' }, { participantId: 'team-b', name: 'B' }],
      seats: [
        { id: 'seat-1', seedGroupId: 'west', groupSetPerSeason: false, seed: 1, matchNumber: 1, startingSideNumber: 1, participantId: 'team-a', choices: [{ participantId: 'team-a', name: 'A' }, { participantId: 'team-b', name: 'B' }], groupChoices: [] },
        { id: 'seat-2', seedGroupId: 'west', groupSetPerSeason: false, seed: 2, matchNumber: null, startingSideNumber: null, participantId: null, choices: [{ participantId: 'team-b', name: 'B' }], groupChoices: [] },
        // A third's seat whose group the Season sets, not set yet (10h.3a).
        { id: 'seat-3', seedGroupId: null, groupSetPerSeason: true, seed: 3, matchNumber: 2, startingSideNumber: 2, participantId: null, choices: [], groupChoices: [{ seedGroupId: 'west', choices: [{ participantId: 'team-b', name: 'B' }] }] },
      ],
      seatsWithTeamCount: 1,
      playInLinks: [],
      providerSeeds: ProviderPlayoffSeeds.SENT,
    };

    // The event playing the slot is the server's own: the dialog reads the seats, not the event.
    expect(toSeasonSlotBracketSeatsDto({ ...dto, sportEventId: 'event-1' })).toEqual({ ...dto, groups: [{ ...dto.groups[0], shownName: 'West' }] });
  });

  it('maps a play-in link to a seat with no match and side, and one to a match and side with no seat', () => {
    const slot = {
      seasonSlotId: 'play-in', editable: true, namesEditable: true, sportEventId: null, groups: [], teams: [], seats: [], seatsWithTeamCount: 0, providerSeeds: ProviderPlayoffSeeds.NOT_SENT,
      playInLinks: [
        { slotId: 'play-in', matchNumber: 1, outcome: PlayInOutcome.WINNER, target: { kind: PlayInLinkTargetKind.SEAT, seatId: 'seat-16' } },
        { slotId: 'play-in', matchNumber: 2, outcome: PlayInOutcome.LOSER, target: { kind: PlayInLinkTargetKind.SIDE, matchNumber: 3, sideNumber: 2 } },
      ],
    } as const;

    expect(toSeasonSlotBracketSeatsDto({ ...slot, playInLinks: [...slot.playInLinks], groups: [], teams: [], seats: [] }).playInLinks).toEqual([
      { matchNumber: 1, outcome: PlayInOutcome.WINNER, toSeatId: 'seat-16', toMatchNumber: null, toSideNumber: null },
      { matchNumber: 2, outcome: PlayInOutcome.LOSER, toSeatId: null, toMatchNumber: 3, toSideNumber: 2 },
    ]);
  });

  it('shows a region by its name this Season once set, and by its own name until then (10h.2f)', () => {
    const groups = toSeasonSeedGroupListResponse([
      { id: 'r1', code: 'REGION_1', name: 'Region 1', conferenceId: null, namedPerSeason: true, seasonName: 'East' },
      { id: 'r2', code: 'REGION_2', name: 'Region 2', conferenceId: null, namedPerSeason: true, seasonName: null },
    ]).groups;

    expect(groups.map((group) => group.shownName)).toEqual(['East', 'Region 2']);
  });
});
