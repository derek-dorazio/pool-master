/**
 * Reading a refusal's typed details by its code (#3557): `errorDetailsOf` answers the details only
 * for the code asked about, and only when they parse as that code's published component. The two
 * members read whatever the code (#4312): the request field a refusal is about, and the step it offers.
 */
import { errorDetailsOf, errorFactsOf, refusalOfferOf, refusedFieldOf } from '@poolmaster/contract/error-details';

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

describe('refusedFieldOf', () => {
  it.each([
    ['ACCOUNT_EMAIL_TAKEN', 'email'],
    ['ACCOUNT_USERNAME_TAKEN', 'username'],
    ['ADMIN_OVERRIDE_NOTE_REQUIRED', 'note'],
    ['SYNC_FINDING_WAIVE_NOTE_REQUIRED', 'waiveNote'],
    ['SQUAD_NAME_TAKEN', 'name'],
    ['SQUAD_NAME_TAKEN', 'teamName'],
    ['CONTEST_ENTRY_NAME_DUPLICATE', 'name'],
    ['CONTEST_ENTRY_NAME_DUPLICATE', 'entryName'],
    ['CONTEST_TIEBREAKER_NOT_TAKEN', 'tiebreakerValue'],
    ['CONTEST_TIEBREAKER_OUT_OF_RANGE', 'tiebreakerValue'],
    ['CONTEST_TIEBREAKER_MISSING', 'tiebreakerValue'],
    ['LEAGUE_CODE_CONFLICT', 'leagueCode'],
    ['LEAGUE_CODE_RESERVED', 'leagueCode'],
    ['LEAGUE_PLAN_BELOW_PREVIEW', 'plan'],
    ['CUP_CUSTOM_POINTS_INVALID', 'customPoints'],
    ['POINTS_PROFILE_NOT_ALLOWED', 'platformPointsProfileId'],
    ['TIME_ZONE_UNKNOWN', 'timezone'],
    ['LOCALE_UNKNOWN', 'locale'],
    ['PROFILE_FIRST_SOURCES_DIFFER', 'pricingProfile'],
    ['PLATFORM_TIER_PROFILE_INVALID', 'ranges'],
    ['PLATFORM_TIER_PROFILE_INVALID', 'sources'],
  ])('answers the request field a %s refusal is about, %s', (code, field) => {
    expect(refusedFieldOf({ code, details: { field } })).toBe(field);
  });

  it('answers no field for a refusal about the whole request, one naming a field its code does not publish, or no refusal', () => {
    expect(refusedFieldOf({ code: 'SQUAD_INACTIVE', details: { field: 'name' } })).toBeUndefined();
    expect(refusedFieldOf({ code: 'PLAN_SPORTS_LEAGUE_LIMIT_REACHED', details: { offers: 'SEE_PLANS' } })).toBeUndefined();
    expect(refusedFieldOf({ code: 'SQUAD_NAME_TAKEN', details: { field: 'leagueCode' } })).toBeUndefined();
    expect(refusedFieldOf(null)).toBeUndefined();
  });
});

describe('errorFactsOf', () => {
  it('answers a refusal\'s numbers and plain strings by name, and no list', () => {
    expect(errorFactsOf({ code: 'PLATFORM_TIER_PROFILE_TIER_TOO_SMALL', details: { field: 'platformTierProfileId', tierNumber: 3, teamCount: 1, minTeamCount: 2 } }))
      .toEqual({ field: 'platformTierProfileId', tierNumber: 3, teamCount: 1, minTeamCount: 2 });
    expect(errorFactsOf({ code: 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING', details: { strandedClutchCards: [], strandedClutchCardTotal: 4 } })).toEqual({ strandedClutchCardTotal: 4 });
  });

  it('answers no facts for a code that carries none, and undefined where details a code carries are missing or malformed', () => {
    expect(errorFactsOf({ code: 'CONTEST_FULL' })).toEqual({});
    expect(errorFactsOf({ code: 'PLATFORM_TIER_PROFILE_TIER_TOO_SMALL' })).toBeUndefined();
    expect(errorFactsOf({ code: 'PLATFORM_TIER_PROFILE_TIER_TOO_SMALL', details: { tierNumber: 'three' } })).toBeUndefined();
  });
});

describe('refusalOfferOf', () => {
  it('answers the step a refusal offers', () => {
    expect(refusalOfferOf({ code: 'PLAN_SPORTS_LEAGUE_LIMIT_REACHED', details: { offers: 'SEE_PLANS' } })).toBe('SEE_PLANS');
    expect(refusalOfferOf({ code: 'LEAGUE_ALREADY_MEMBER', details: { offers: 'GO_TO_LEAGUE' } })).toBe('GO_TO_LEAGUE');
  });

  it('answers no step where the viewer may take none, or the refusal has none to offer', () => {
    expect(refusalOfferOf({ code: 'PLAN_SPORTS_LEAGUE_LIMIT_REACHED', details: { offers: null } })).toBeUndefined();
    expect(refusalOfferOf({ code: 'SQUAD_NAME_TAKEN', details: { field: 'name' } })).toBeUndefined();
    expect(refusalOfferOf(undefined)).toBeUndefined();
  });
});
