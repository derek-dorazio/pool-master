import { describe, expect, it } from 'vitest';
import type { EventPageDto, EventPageOfferScoringProfileDto } from '@/lib/api';
import { championshipWeekendFixture, offerFixture } from '@/features/event-pages/event-page-test-fixtures';
import { clutchCardTypes } from './clutch-card-types';

const REDZONE: EventPageOfferScoringProfileDto = {
  code: 'REDZONE',
  weights: [
    { stat: 'PASSING_TOUCHDOWNS', points: 4, perUnits: 1 },
    { stat: 'RECEPTIONS', points: 1, perUnits: 1 },
    { stat: 'PASSING_YARDS', points: 1, perUnits: 25 },
  ],
};
const TRIPLE_THREAT: EventPageOfferScoringProfileDto = {
  code: 'TRIPLE_THREAT',
  weights: [{ stat: 'POINTS', points: 1, perUnits: 1 }, { stat: 'REBOUNDS', points: 1, perUnits: 1 }],
};

function page(id: string, sportLeagueName: string, profile: EventPageOfferScoringProfileDto | null): EventPageDto {
  return championshipWeekendFixture({ id, sportLeagueName, offers: [offerFixture(`clutch-${id}`, { scoringProfile: profile })] });
}

describe('a card type\'s formula', () => {
  it('reads each weight in the API\'s order as its stat\'s name, times its points and divided by its units only when more than 1', () => {
    expect(clutchCardTypes([page('nfl', 'NFL', REDZONE)]).map((type) => type.formula)).toEqual(['4 × passing touchdowns + receptions + passing yards ÷ 25']);
  });
});

describe('clutchCardTypes', () => {
  it('groups the offers by scoring profile code, so two leagues on one profile share one card type and name both leagues', () => {
    const types = clutchCardTypes([page('nfl', 'NFL', REDZONE), page('cfp', 'College Football', REDZONE)]);

    expect(types.map((type) => [type.code, type.leagueNames, type.words.name])).toEqual([['REDZONE', ['NFL', 'College Football'], 'Redzone']]);
  });

  it('shows two card types for one sport whose leagues use two profiles, in the order the pages first name them, and skips an offer with no profile', () => {
    const types = clutchCardTypes([page('nba', 'NBA', TRIPLE_THREAT), page('nfl', 'NFL', REDZONE), page('other', 'Other', null), page('wnba', 'WNBA', TRIPLE_THREAT)]);

    expect(types.map((type) => [type.code, type.leagueNames])).toEqual([['TRIPLE_THREAT', ['NBA', 'WNBA']], ['REDZONE', ['NFL']]]);
  });
});
