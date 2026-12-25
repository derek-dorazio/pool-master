/**
 * MLS switched on with its BALLDONTLIE feed (#3857), read back from real Postgres after every
 * migration has run: one provider mapping, each regular-season matchweek the feed's round of the
 * same number (as the Premier League's are), no feed place on a playoff slot until the feed's
 * playoff numbering is recorded, a provider season id on each Season, and its one-event playoffs
 * named by the model. No mocks.
 */
import { LeaguePhase, SlotKind } from '@poolmaster/shared/domain';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

/** MLS, found by its URL segment, with its BALLDONTLIE mappings and everything they place. */
async function mls() {
  return getPrisma().sportLeague.findUniqueOrThrow({
    where: { urlSegment: 'mls' },
    select: {
      isActive: true,
      seasons: { select: { name: true, championshipYear: true, providerMappings: { select: { providerSeasonId: true } } } },
      competitions: { select: { code: true, name: true, phase: { select: { phase: true } }, slots: { select: { id: true, slotKind: true, weekNumber: true } } } },
      sportLeagueProviderMappings: {
        where: { providerLeague: { providerId: BALLDONTLIE_TEST_PROVIDER_ID } },
        select: {
          providerLeague: { select: { code: true, playoffSeeds: true } },
          slotMappings: { select: { sportLeagueCompetitionSlotId: true, matchType: true, providerSeasonType: true, providerPlace: true } },
          positionCodes: { select: { providerCode: true, meaning: true, position: { select: { code: true } } } },
        },
      },
    },
  });
}

describe('MLS and its BALLDONTLIE feed', () => {
  it('is switched on and read through one BALLDONTLIE provider league, mls, which sends no playoff seeds', async () => {
    const league = await mls();

    expect(league.isActive).toBe(true);
    expect(league.sportLeagueProviderMappings.map((mapping) => [mapping.providerLeague.code, mapping.providerLeague.playoffSeeds])).toEqual([['mls', 'NOT_SENT']]);
  });

  it('places each of the 34 regular-season matchweeks at the feed\'s regular-season round of its week number, and no playoff slot', async () => {
    const league = await mls();
    const [mapping] = league.sportLeagueProviderMappings;
    const weeks = league.competitions.filter((competition) => competition.phase.phase === LeaguePhase.REGULAR).flatMap((competition) => competition.slots);
    const placeOf = new Map(mapping.slotMappings.map((slot) => [slot.sportLeagueCompetitionSlotId, [slot.matchType, slot.providerSeasonType, slot.providerPlace]]));

    expect(weeks).toHaveLength(34);
    expect(weeks.every((week) => week.slotKind === SlotKind.WEEK)).toBe(true);
    expect(weeks.map((week) => placeOf.get(week.id))).toEqual(weeks.map((week) => ['SEASON_PLACE', 'REGULAR_SEASON', week.weekNumber]));
    expect(mapping.slotMappings).toHaveLength(34);
  });

  it('maps each position code the feed\'s rosters send to a position of MLS, the goalkeeper\'s G to GK, so a roster sync gives its Clutch Cards players (#3878)', async () => {
    const [mapping] = (await mls()).sportLeagueProviderMappings;

    expect(Object.fromEntries(mapping.positionCodes.map((code) => [code.providerCode, [code.meaning, code.position?.code ?? null]]))).toEqual({
      D: ['NAMES_POSITION', 'D'],
      M: ['NAMES_POSITION', 'M'],
      F: ['NAMES_POSITION', 'F'],
      G: ['NAMES_POSITION', 'GK'],
    });
  });

  it('names each Season to the feed by its championship year and names its one-event playoffs MLS Cup Playoffs', async () => {
    const league = await mls();

    expect(Object.fromEntries(league.seasons.map((season) => [season.name, season.providerMappings.map((each) => each.providerSeasonId)]))).toEqual(
      Object.fromEntries(league.seasons.map((season) => [season.name, [String(season.championshipYear)]])),
    );
    expect(league.competitions.filter((competition) => competition.code === 'POSTSEASON').map((competition) => competition.name)).toEqual(['MLS Cup Playoffs']);
  });
});
