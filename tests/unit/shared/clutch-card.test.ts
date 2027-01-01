import { expect } from '@jest/globals';
import { CLUTCH_CARD_STATS_SYNC, ContestType, ProviderSyncKind, changeTakesClutchCardAway, offeredTemplates, offersClutchCard, playerPickLeagueIds } from '@poolmaster/shared/domain';
import { withTypeDefinition } from '../../support/contest-type-definitions';

// Which leagues offer the Clutch Card (#2030, #3878), and which templates the create flow and the
// template list offer for it.

const OFFERING: { platformScoringProfileId: string | null; platformRatingProfileId: string | null; playerPlatformTierProfileId: string | null } = { platformScoringProfileId: 'scoring-nfl', platformRatingProfileId: 'rating-standard', playerPlatformTierProfileId: 'profile-stars' };

type Profiles = typeof OFFERING;

/** A league with these profiles, its roster sync reading a provider league that lists players or not, and its box scores one whose provider sends player stats or not; `null` leaves a sync off. */
function leagueOf(profiles: Profiles, { listsPlayers = true, hasPlayerStats = true }: { listsPlayers?: boolean | null; hasPlayerStats?: boolean | null } = {}) {
  return {
    ...profiles,
    syncProviders: [
      ...(listsPlayers === null ? [] : [{ syncKind: ProviderSyncKind.ROSTER, mapping: { providerHasPlayerStats: true, providerLeagueListsPlayers: listsPlayers } }]),
      ...(hasPlayerStats === null ? [] : [{ syncKind: CLUTCH_CARD_STATS_SYNC, mapping: { providerHasPlayerStats: hasPlayerStats, providerLeagueListsPlayers: true } }]),
    ],
  };
}

describe('offersClutchCard', () => {
  it('offers it where the roster sync reads a league that lists players, the box scores provider sends player stats, and the league names a scoring, a rating and a player tier profile', () => {
    expect(offersClutchCard(leagueOf(OFFERING))).toBe(true);
  });

  it('does not offer it without player stats, without a box scores provider, or without either profile', () => {
    expect([
      offersClutchCard(leagueOf(OFFERING, { hasPlayerStats: false })),
      offersClutchCard(leagueOf(OFFERING, { hasPlayerStats: null })),
      offersClutchCard(leagueOf({ ...OFFERING, platformScoringProfileId: null })),
      offersClutchCard(leagueOf({ ...OFFERING, playerPlatformTierProfileId: null })),
    ]).toEqual([false, false, false, false]);
  });

  it('does not offer it on a league whose roster sync reads a provider league listing no players, or reads none, since a card with no players to pick cannot be made (#3878)', () => {
    expect([
      offersClutchCard(leagueOf(OFFERING, { listsPlayers: false })),
      offersClutchCard(leagueOf(OFFERING, { listsPlayers: null })),
    ]).toEqual([false, false]);
  });

  it('does not offer it on a league naming no rating profile, whose players are never rated and so never tiered for a later round', () => {
    expect(offersClutchCard(leagueOf({ ...OFFERING, platformRatingProfileId: null }))).toBe(false);
  });
});

describe('changeTakesClutchCardAway (#3520, #3536)', () => {
  const league = (hasPlayerStats: boolean, profiles = OFFERING) => leagueOf(profiles, { hasPlayerStats });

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

describe('changeTakesClutchCardAway, by the providers its syncs read (#3536, #3878)', () => {
  const stats = (providerHasPlayerStats: boolean) => ({ syncKind: CLUTCH_CARD_STATS_SYNC, mapping: { providerHasPlayerStats, providerLeagueListsPlayers: true } });
  const roster = (providerLeagueListsPlayers: boolean) => ({ syncKind: ProviderSyncKind.ROSTER, mapping: { providerHasPlayerStats: true, providerLeagueListsPlayers } });

  it('takes it away when the box scores provider after the change sends no player stats, or there is none', () => {
    expect([
      changeTakesClutchCardAway(leagueOf(OFFERING), { syncs: [stats(false)] }),
      changeTakesClutchCardAway(leagueOf(OFFERING), { syncs: [{ syncKind: CLUTCH_CARD_STATS_SYNC, mapping: null }] }),
    ]).toEqual([true, true]);
  });

  it('takes it away when the roster sync after the change reads a provider league that lists no players, or none', () => {
    expect([
      changeTakesClutchCardAway(leagueOf(OFFERING), { syncs: [roster(false)] }),
      changeTakesClutchCardAway(leagueOf(OFFERING), { syncs: [{ syncKind: ProviderSyncKind.ROSTER, mapping: null }] }),
    ]).toEqual([true, true]);
  });

  it('does not when the new providers list players and send player stats too, or the league did not offer it before', () => {
    expect([
      changeTakesClutchCardAway(leagueOf(OFFERING), { syncs: [roster(true), stats(true)] }),
      changeTakesClutchCardAway(leagueOf(OFFERING, { hasPlayerStats: false }), { syncs: [{ syncKind: CLUTCH_CARD_STATS_SYNC, mapping: null }] }),
      changeTakesClutchCardAway(leagueOf(OFFERING, { listsPlayers: false }), { syncs: [roster(false)] }),
    ]).toEqual([false, false, false]);
  });
});

describe('offeredTemplates', () => {
  const template = (contestType: ContestType, sportLeagueId: string) => withTypeDefinition({ contestType, sportLeagueId });

  it('asks only about the leagues of templates that pick players, each once', () => {
    expect(playerPickLeagueIds([template(ContestType.CLUTCH_CARD, 'nfl'), template(ContestType.CLUTCH_CARD, 'nfl'), template(ContestType.TIERED, 'pga')])).toEqual(['nfl']);
  });

  it('leaves out a player-pick template of a league that does not offer it, and keeps every other template', () => {
    const templates = [template(ContestType.CLUTCH_CARD, 'nfl'), template(ContestType.CLUTCH_CARD, 'nba'), template(ContestType.TIERED, 'nba')];

    expect(offeredTemplates(templates, new Set(['nfl']))).toEqual([templates[0], templates[2]]);
  });
});
