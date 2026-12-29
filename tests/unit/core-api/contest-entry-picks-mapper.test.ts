import { mapContestEntryPickRowToDomain, mapSeasonTeamPickRowToDomain } from '../../../packages/core-api/src/mappers/contest-entry-picks.mapper';

const AT = new Date('2026-06-01T12:00:00.000Z');
const facts = { id: 'pick-1', entryId: 'entry-1', isAutoPicked: false, pickedAt: AT, createdAt: AT, updatedAt: AT };

describe('contest entry pick mappers', () => {
  it('reads a field row\'s pick with its place in the lineup and the deal, and leaves both unset where the row stores none', () => {
    expect(mapContestEntryPickRowToDomain({ ...facts, sportEventParticipantId: 'row-1', lineupSlot: 2, pickSequence: 7 }))
      .toEqual({ ...facts, sportEventParticipantId: 'row-1', lineupSlot: 2, pickSequence: 7 });
    expect(mapContestEntryPickRowToDomain({ ...facts, sportEventParticipantId: 'row-1', lineupSlot: null, pickSequence: null }))
      .toEqual({ ...facts, sportEventParticipantId: 'row-1', lineupSlot: undefined, pickSequence: undefined });
  });

  it('reads a whole-Season contest\'s pick as a pick of its Season team, never of a field row', () => {
    const pick = mapSeasonTeamPickRowToDomain({ ...facts, sportLeagueSeasonTeamId: 'team-1', lineupSlot: 1, pickSequence: null });

    expect(pick).toEqual({ ...facts, sportLeagueSeasonTeamId: 'team-1', lineupSlot: 1, pickSequence: undefined });
    expect(pick).not.toHaveProperty('sportEventParticipantId');
  });
});
