/**
 * What a screen reads of a refusal's typed details, whatever its code: the facts its sentence names
 * (#4729), the request field it is about and the step it offers (#4312). Each answers only from
 * details that parse as that code's published component (#3557).
 */
import { errorFactsOf, refusalOfferOf, refusedFieldOf } from '@poolmaster/contract/error-details';

const stranded = {
  strandedClutchCards: { names: ['Week 1 Clutch Card'], more: 2 },
};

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
  it('answers a refusal\'s numbers, plain strings and few names by name, and no other object or list', () => {
    expect(errorFactsOf({ code: 'PLATFORM_TIER_PROFILE_TIER_TOO_SMALL', details: { field: 'platformTierProfileId', tierNumber: 3, teamCount: 1, minTeamCount: 2 } }))
      .toEqual({ field: 'platformTierProfileId', tierNumber: 3, teamCount: 1, minTeamCount: 2 });
    expect(errorFactsOf({ code: 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING', details: stranded })).toEqual(stranded);
    expect(errorFactsOf({ code: 'PROVIDER_SWITCH_NOT_READY', details: { state: 'BLOCKED', blockers: ['CLUTCH_CARD_RUNNING'], ...stranded } })).toEqual({ state: 'BLOCKED', ...stranded });
  });

  it('answers no facts for a code that carries none, and undefined where details a code carries are missing or malformed', () => {
    expect(errorFactsOf({ code: 'CONTEST_FULL' })).toEqual({});
    expect(errorFactsOf({ code: 'PLATFORM_TIER_PROFILE_TIER_TOO_SMALL' })).toBeUndefined();
    expect(errorFactsOf({ code: 'PLATFORM_TIER_PROFILE_TIER_TOO_SMALL', details: { tierNumber: 'three' } })).toBeUndefined();
    expect(errorFactsOf({ code: 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING', details: { strandedClutchCards: ['Week 1 Clutch Card'] } })).toBeUndefined();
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
