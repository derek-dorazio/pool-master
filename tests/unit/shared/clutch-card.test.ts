import { expect } from '@jest/globals';
import { ContestType, offeredTemplates, offersClutchCard, playerPickLeagueIds } from '@poolmaster/shared/domain';

// Which leagues offer the Clutch Card (#2030), and which templates the create flow and the
// template list offer for it.

const OFFERING = { platformScoringProfileId: 'scoring-nfl', playerPlatformTierProfileId: 'profile-stars' };

describe('offersClutchCard', () => {
  it('offers it where the synced provider sends player stats and the league names a scoring and a player tier profile', () => {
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
