import { describe, expect, it } from 'vitest';
import { Sport } from '@poolmaster/contract';
import type { ContestDetailDto } from '@/lib/api';
import { sportPlay } from '@/test/sport-play';
import {
  contestMatchNoun,
  contestParticipantNoun,
  contestRosterParticipantNoun,
  contestScoreUnit,
  selectionParticipantLabel,
} from './contest-sport';

type ContestSportFacts = Pick<ContestDetailDto, 'sport' | 'sportEvents'>;

function golfContest(sportEvents: ContestDetailDto['sportEvents']): ContestSportFacts {
  return { sport: Sport.GOLF, sportEvents };
}

const MASTERS: ContestDetailDto['sportEvents'][number] = {
  sportEventId: 'event-1',
  name: 'The Masters', weekName: null,
  startDate: '2026-04-09T12:00:00.000Z',
  endDate: null,
  status: 'SCHEDULED',
  tierSetSeasonSlotId: null,
  ...sportPlay(Sport.GOLF),
};

describe('the words a contest reads from its sport', () => {
  it('calls a pick by its sport\'s word whether or not the contest\'s events are listed, and not by the generic word', () => {
    expect(contestRosterParticipantNoun(golfContest([])).one).toBe(contestRosterParticipantNoun(golfContest([MASTERS])).one);
    expect(contestRosterParticipantNoun(golfContest([])).one).not.toBe(contestParticipantNoun(null).one);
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
