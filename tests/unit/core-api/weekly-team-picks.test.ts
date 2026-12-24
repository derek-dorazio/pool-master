/**
 * A weekly pool's picks as team picks (10h.2f.2): a pick'em or survivor pick always names a team,
 * so a seat pick reaching one is a broken invariant, thrown rather than skipped.
 */
import { expect } from '@jest/globals';
import { weeklySeasonTeamPicks, weeklyTeamPicks } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/game-picks';

describe('weekly team picks', () => {
  it('keeps every team pick with its team, and its participant across events', () => {
    expect(weeklyTeamPicks([{ id: 'p1', sportEventParticipantId: 'row-a', fedSeasonSeatId: null }])).toEqual([{ id: 'p1', sportEventParticipantId: 'row-a', fedSeasonSeatId: null }]);
    expect(weeklySeasonTeamPicks([{ id: 'p1', sportEventParticipantId: 'row-a', fedSeasonSeatId: null, participantId: 'team-a' }])).toEqual([{ id: 'p1', sportEventParticipantId: 'row-a', fedSeasonSeatId: null, participantId: 'team-a' }]);
  });

  it('throws on a pick naming a fed seat or nothing, and on a season pick naming no participant, rather than drop it', () => {
    expect(() => weeklyTeamPicks([{ sportEventParticipantId: null, fedSeasonSeatId: 'seat-16' }])).toThrow('names a fed seat, not a team');
    expect(() => weeklyTeamPicks([{ sportEventParticipantId: null, fedSeasonSeatId: null }])).toThrow('names neither a team nor a fed seat');
    expect(() => weeklySeasonTeamPicks([{ sportEventParticipantId: 'row-a', fedSeasonSeatId: null, participantId: null }])).toThrow('names no participant');
  });
});
