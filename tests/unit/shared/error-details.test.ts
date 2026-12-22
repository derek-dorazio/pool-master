/**
 * Reading a refusal's typed details by its code (#3557): `errorDetailsOf` answers the details only
 * for the code asked about, and only when they parse as that code's published component.
 */
import { errorDetailsOf } from '@poolmaster/contract/error-details';

const stranded = {
  strandedClutchCards: [{ contestId: '6f1c1a8e-3b5d-4c2a-9e7f-0a1b2c3d4e5f', name: 'Week 1 Clutch Card', sportLeagueId: '7a2d2b9f-4c6e-4d3b-8f80-1b2c3d4e5f60', sportLeagueName: 'NFL' }],
  strandedClutchCardTotal: 1,
};

describe('errorDetailsOf', () => {
  it('answers the typed details of a refusal with the code asked about', () => {
    expect(errorDetailsOf('SPORT_LEAGUE_CLUTCH_CARD_RUNNING', { code: 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING', details: stranded })).toEqual(stranded);
  });

  it('answers nothing for a refusal with another code, so details are never read as another code\'s', () => {
    expect(errorDetailsOf('PROVIDER_CLUTCH_CARD_RUNNING', { code: 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING', details: stranded })).toBeUndefined();
  });

  it('answers nothing where there is no refusal at all', () => {
    expect(errorDetailsOf('SPORT_LEAGUE_CLUTCH_CARD_RUNNING', null)).toBeUndefined();
    expect(errorDetailsOf('SPORT_LEAGUE_CLUTCH_CARD_RUNNING', undefined)).toBeUndefined();
  });

  it('answers nothing for details that do not parse as the code\'s component, rather than passing on a wrong shape', () => {
    expect(errorDetailsOf('SPORT_LEAGUE_CLUTCH_CARD_RUNNING', { code: 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING', details: { strandedClutchCards: 'none' } })).toBeUndefined();
    expect(errorDetailsOf('PLAN_FEATURE_NOT_INCLUDED', { code: 'PLAN_FEATURE_NOT_INCLUDED' })).toBeUndefined();
  });
});
