import { describe, expect, it } from 'vitest';
import type { EventPageScoringProfileDto } from '@/lib/api';
import { clutchCardTypes } from './clutch-card-types';

const REDZONE: EventPageScoringProfileDto = {
  code: 'REDZONE',
  weights: [
    { stat: 'PASSING_TOUCHDOWNS', points: 4, perUnits: 1 },
    { stat: 'RECEPTIONS', points: 1, perUnits: 1 },
    { stat: 'PASSING_YARDS', points: 1, perUnits: 25 },
  ],
  sportLeagueNames: ['NFL', 'College Football'],
};
const TRIPLE_THREAT: EventPageScoringProfileDto = {
  code: 'TRIPLE_THREAT',
  weights: [{ stat: 'POINTS', points: 1, perUnits: 1 }, { stat: 'REBOUNDS', points: 1, perUnits: 1 }],
  sportLeagueNames: ['NBA'],
};

describe('clutchCardTypes', () => {
  it('reads each weight in the API\'s order as its stat\'s name, times its points and divided by its units only when more than 1', () => {
    expect(clutchCardTypes([REDZONE]).map((type) => type.formula)).toEqual(['4 × passing touchdowns + receptions + passing yards ÷ 25']);
  });

  it('gives one card type per scoring profile, in the API\'s order, with its name and every league the API says uses it', () => {
    expect(clutchCardTypes([TRIPLE_THREAT, REDZONE]).map((type) => [type.code, type.leagueNames, type.words.name]))
      .toEqual([['TRIPLE_THREAT', ['NBA'], 'Triple Threat'], ['REDZONE', ['NFL', 'College Football'], 'Redzone']]);
  });
});
