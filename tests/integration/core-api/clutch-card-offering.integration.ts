/**
 * Which sport leagues offer the Clutch Card (#2030) against real Postgres: the reader joins each
 * league's scoring, rating and player tier profiles to its selected provider's player stats flag,
 * and only a league with all four offers player picks. No mocks of the database.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ProviderCode, Sport } from '@poolmaster/shared/domain';
import { PrismaClutchCardOfferingReader } from '../../../packages/core-api/src/adapters';
import { syncLeagueTo } from '../../support/league-sync';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

let providerHadPlayerStats = false;

beforeAll(async () => {
  await setupIntegrationTests();
  const provider = await getPrisma().provider.findFirstOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { hasPlayerStats: true } });
  providerHadPlayerStats = provider.hasPlayerStats;
});
afterAll(async () => {
  // The provider row is seeded by migration and shared by every suite: put its flag back.
  await getPrisma().provider.updateMany({ where: { code: ProviderCode.BALLDONTLIE }, data: { hasPlayerStats: providerHadPlayerStats } });
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const setProviderPlayerStats = (hasPlayerStats: boolean) =>
  getPrisma().provider.updateMany({ where: { code: ProviderCode.BALLDONTLIE }, data: { hasPlayerStats } });

/** A football league of the test's own, synced to the NFL feed unless `synced` is false, naming the profiles asked for (a rating profile unless `rating` is false). */
async function league(input: { synced?: boolean; scoring: boolean; rating?: boolean; playerTiers: boolean }): Promise<string> {
  const prisma = getPrisma();
  const row = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Offering ${randomUUID().slice(0, 8)}` });
  if (input.synced !== false) await syncLeagueTo(prisma, row.id, 'nfl');
  const scoring = await prisma.platformScoringProfile.findUniqueOrThrow({ where: { code: 'REDZONE' }, select: { id: true } });
  const rating = await prisma.platformRatingProfile.findUniqueOrThrow({ where: { code: 'STANDARD' }, select: { id: true } });
  const stars = await prisma.platformTierProfile.findUniqueOrThrow({ where: { code: 'CLUTCH_CARD_STARS' }, select: { id: true } });
  await prisma.sportLeague.update({
    where: { id: row.id },
    data: {
      platformScoringProfileId: input.scoring ? scoring.id : null,
      platformRatingProfileId: input.rating === false ? null : rating.id,
      playerPlatformTierProfileId: input.playerTiers ? stars.id : null,
    },
  });
  return row.id;
}

describe('PrismaClutchCardOfferingReader (#2030)', () => {
  it('offers the Clutch Card only on a league synced to a provider sending player stats that names a scoring, a rating and a player tier profile', async () => {
    await setProviderPlayerStats(true);
    const offering = await league({ scoring: true, playerTiers: true });
    const noPlayerTiers = await league({ scoring: true, playerTiers: false });
    const noScoring = await league({ scoring: false, playerTiers: true });
    const noRating = await league({ scoring: true, rating: false, playerTiers: true });
    const unsynced = await league({ synced: false, scoring: true, playerTiers: true });

    const offered = await new PrismaClutchCardOfferingReader(getPrisma()).findOfferingLeagueIds([offering, noPlayerTiers, noScoring, noRating, unsynced, offering]);

    expect([...offered]).toEqual([offering]);
  });

  it('offers it on no league while the provider sends no player stats', async () => {
    await setProviderPlayerStats(false);
    const ready = await league({ scoring: true, playerTiers: true });

    expect(await new PrismaClutchCardOfferingReader(getPrisma()).findOfferingLeagueIds([ready])).toEqual(new Set());
  });

  it('answers each offering league with the scoring profile it names, which a new Clutch Card copies, and leaves the others out (#2027)', async () => {
    await setProviderPlayerStats(true);
    const offering = await league({ scoring: true, playerTiers: true });
    const noPlayerTiers = await league({ scoring: true, playerTiers: false });
    const scoring = await getPrisma().platformScoringProfile.findUniqueOrThrow({ where: { code: 'REDZONE' }, select: { id: true } });

    const profiles = await new PrismaClutchCardOfferingReader(getPrisma()).findOfferedScoringProfileIds([offering, noPlayerTiers]);

    expect([...profiles]).toEqual([[offering, scoring.id]]);
  });

  it('reads nothing for no league and answers an empty set', async () => {
    expect(await new PrismaClutchCardOfferingReader(getPrisma()).findOfferingLeagueIds([])).toEqual(new Set());
  });
});
