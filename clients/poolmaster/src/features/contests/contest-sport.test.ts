import { describe, expect, it } from 'vitest';
import { Sport } from '@poolmaster/contract';
import {
  contestMatchNoun,
  contestParticipantNoun,
  contestRosterParticipantNoun,
  contestScoreUnit,
  selectionParticipantLabel,
} from './contest-sport';

describe('the words a contest reads from its sport', () => {
  it('calls a pick by its sport\'s word, not the generic word, and a player wherever the contest picks players', () => {
    expect(contestRosterParticipantNoun({ sport: Sport.GOLF, picksPlayers: false }).one).toBe('golfer');
    expect(contestRosterParticipantNoun({ sport: Sport.GOLF, picksPlayers: false }).one).not.toBe(contestParticipantNoun(null).one);
    expect(contestRosterParticipantNoun({ sport: Sport.BASKETBALL, picksPlayers: true })).toEqual({ one: 'player', many: 'players' });
  });

  it('calls a match by the sport\'s word, and by the generic game word with no sport', () => {
    expect(contestMatchNoun(Sport.TENNIS).one).not.toBe(contestMatchNoun(null).one);
  });

  it('names a seeded participant with their seed first, and an unseeded one by name alone', () => {
    expect(selectionParticipantLabel({ participantName: 'Duke', seedNumber: 1 })).toBe('(1) Duke');
    expect(selectionParticipantLabel({ participantName: 'Duke', seedNumber: null })).toBe('Duke');
  });

  it('reads the score unit from the sport, and the generic one with no sport', () => {
    expect(contestScoreUnit(Sport.TENNIS)).not.toBe(contestScoreUnit(undefined));
  });
});
