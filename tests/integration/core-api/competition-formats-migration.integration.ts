/**
 * The scored formats migration 043810 seeds (#2430), against real Postgres: PGA TOUR's BALLDONTLIE
 * mapping, the one feed that names a format, scores individual stroke play and nothing else, so a
 * team stroke play tournament on it is neither offered nor released. No mocks.
 */
import { expect } from '@jest/globals';
import { CompetitionFormat } from '@poolmaster/shared/domain';
import { PrismaSportLeagueSeasonRepository } from '../../../packages/core-api/src/adapters/prisma-sport-league-season-repository';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** The reference rows the baseline migrations seed. */
const PGA_TOUR = '2d39e488-42b8-4354-b8ca-47852b8a60b5';
const BALLDONTLIE = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11';
/** The provider leagues whose adapter maps a format onto each event: BALLDONTLIE's PGA. A new one is added here with its rows. */
const FORMAT_SENDING_LEAGUES = [{ providerId: BALLDONTLIE, code: 'pga' }] as const;

describe('the scored formats (migration 043810)', () => {
  it('gives PGA TOUR\'s mapping to BALLDONTLIE\'s PGA league individual stroke play as its one scored format', async () => {
    const mappings = await getPrisma().sportLeagueProviderMapping.findMany({
      where: { sportLeagueId: PGA_TOUR, providerLeague: { providerId: BALLDONTLIE, code: 'pga' } },
      select: { scoredFormats: { select: { format: true } } },
    });

    expect(mappings.map((mapping) => mapping.scoredFormats.map((row) => row.format))).toEqual([[CompetitionFormat.INDIVIDUAL_SCORE]]);
  });

  it('gives every mapping of a provider league whose feed names a format at least one scored format, so a new mapping added without one fails here', async () => {
    const mappings = await getPrisma().sportLeagueProviderMapping.findMany({
      where: { OR: FORMAT_SENDING_LEAGUES.map((league) => ({ providerLeague: league })) },
      select: { sportLeagueId: true, _count: { select: { scoredFormats: true } } },
    });

    expect(mappings.map((mapping) => mapping.sportLeagueId)).toContain(PGA_TOUR);
    expect(mappings.filter((mapping) => mapping._count.scoredFormats === 0)).toEqual([]);
  });

  it('gives a scored format to no mapping of a feed that names no format', async () => {
    const rows = await getPrisma().sportLeagueProviderMappingScoredFormat.findMany({
      where: { sportLeagueProviderMapping: { providerLeague: { code: { not: 'pga' } } } },
      select: { id: true },
    });

    expect(rows).toEqual([]);
  });

  it('reads a mapping\'s scored formats as the events sync does, and none for a mapping with no row', async () => {
    const prisma = getPrisma();
    const pga = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: PGA_TOUR, providerLeague: { code: 'pga' } }, select: { id: true } });
    const other = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { providerLeague: { code: { not: 'pga' } } }, select: { id: true } });
    const seasons = new PrismaSportLeagueSeasonRepository(getAppPrisma());

    expect(await seasons.findScoredFormats(pga.id)).toEqual([CompetitionFormat.INDIVIDUAL_SCORE]);
    expect(await seasons.findScoredFormats(other.id)).toEqual([]);
  });
});
