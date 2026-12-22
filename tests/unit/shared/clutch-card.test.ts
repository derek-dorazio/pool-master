import { expect } from '@jest/globals';
import { CLUTCH_CARD_STATS_SYNC, ContestType, changeTakesClutchCardAway, offeredTemplates, offersClutchCard, playerPickLeagueIds } from '@poolmaster/shared/domain';

// Which leagues offer the Clutch Card (#2030), and which templates the create flow and the
// template list offer for it.

const OFFERING: { platformScoringProfileId: string | null; platformRatingProfileId: string | null; playerPlatformTierProfileId: string | null } = { platformScoringProfileId: 'scoring-nfl', platformRatingProfileId: 'rating-standard', playerPlatformTierProfileId: 'profile-stars' };

describe('offersClutchCard', () => {
  it('offers it where the synced provider sends player stats and the league names a scoring, a rating and a player tier profile', () => {
    expect(offersClutchCard(OFFERING, { hasPlayerStats: true })).toBe(true);
  });

  it('does not offer it without player stats, without a synced provider, or without either profile', () => {
    expect([
      offersClutchCard(OFFERING, { hasPlayerStats: false }),
      offersClutchCard(OFFERING, null),
      offersClutchCard({ ...OFFERING, platformScoringProfileId: null }, { hasPlayerStats: true }),
      offersClutchCard({ ...OFFERING, playerPlatformTierProfileId: null }, { hasPlayerStats: true }),
    ]).toEqual([false, false, false, false]);
  });

  it('does not offer it on a league naming no rating profile, whose players are never rated and so never tiered for a later round', () => {
    expect(offersClutchCard({ ...OFFERING, platformRatingProfileId: null }, { hasPlayerStats: true })).toBe(false);
  });
});

describe('changeTakesClutchCardAway (#3520, #3536)', () => {
  /** A league offering it: its box scores' provider sends player stats. */
  const league = (hasPlayerStats: boolean, profiles = OFFERING) => ({
    ...profiles,
    syncProviders: [{ syncKind: CLUTCH_CARD_STATS_SYNC, mapping: { providerHasPlayerStats: hasPlayerStats } }],
  });

  it('takes it away when the edit clears any of the three profiles of a league that offers it', () => {
    expect([
      changeTakesClutchCardAway(league(true), { profiles: { platformScoringProfileId: null } }),
      changeTakesClutchCardAway(league(true), { profiles: { platformRatingProfileId: null } }),
      changeTakesClutchCardAway(league(true), { profiles: { playerPlatformTierProfileId: null } }),
    ]).toEqual([true, true, true]);
  });

  it('does not when the edit swaps a profile for another, leaves the profiles alone, or the league did not offer it before', () => {
    expect([
      changeTakesClutchCardAway(league(true), { profiles: { platformRatingProfileId: 'rating-other' } }),
      changeTakesClutchCardAway(league(true), { profiles: {} }),
      changeTakesClutchCardAway(league(false), { profiles: { platformRatingProfileId: null } }),
      changeTakesClutchCardAway(league(true, { ...OFFERING, playerPlatformTierProfileId: null }), { profiles: { platformRatingProfileId: null } }),
    ]).toEqual([false, false, false, false]);
  });
});

describe('changeTakesClutchCardAway, by the box scores provider (#3536)', () => {
  const league = (hasPlayerStats: boolean) => ({
    ...OFFERING,
    syncProviders: [{ syncKind: CLUTCH_CARD_STATS_SYNC, mapping: { providerHasPlayerStats: hasPlayerStats } }],
  });

  it('takes it away when the box scores provider after the change sends no player stats, or there is none', () => {
    expect([
      changeTakesClutchCardAway(league(true), { statsProvider: { hasPlayerStats: false } }),
      changeTakesClutchCardAway(league(true), { statsProvider: null }),
    ]).toEqual([true, true]);
  });

  it('does not when the new provider sends player stats too, or the league did not offer it before', () => {
    expect([
      changeTakesClutchCardAway(league(true), { statsProvider: { hasPlayerStats: true } }),
      changeTakesClutchCardAway(league(false), { statsProvider: null }),
    ]).toEqual([false, false]);
  });
});

describe('offeredTemplates', () => {
  const template = (contestType: ContestType, sportLeagueId: string) => ({ contestType, sportLeagueId });

  it('asks only about the leagues of templates that pick players, each once', () => {
    expect(playerPickLeagueIds([template(ContestType.CLUTCH_CARD, 'nfl'), template(ContestType.CLUTCH_CARD, 'nfl'), template(ContestType.TIERED, 'pga')])).toEqual(['nfl']);
  });

  it('leaves out a player-pick template of a league that does not offer it, and keeps every other template', () => {
    const templates = [template(ContestType.CLUTCH_CARD, 'nfl'), template(ContestType.CLUTCH_CARD, 'nba'), template(ContestType.TIERED, 'nba')];

    expect(offeredTemplates(templates, new Set(['nfl']))).toEqual([templates[0], templates[2]]);
  });
});
