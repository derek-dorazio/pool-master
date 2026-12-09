/**
 * The root admin's platform lists against Postgres: the rating, scoring and pricing profiles with
 * the sport leagues naming each, a setting's recent changes, and the championship years.
 */
import { randomUUID } from 'node:crypto';
import {
  PrismaChampionshipYearRepository,
  PrismaPlatformPricingProfileRepository,
  PrismaPlatformRatingProfileRepository,
  PrismaPlatformRuntimeConfigRepository,
  PrismaPlatformScoringProfileRepository,
} from '../../../packages/core-api/src/adapters';
import { cleanupTestData, createTestUser, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

describe('PrismaPlatformRatingProfileRepository', () => {
  it('lists every rating profile by code with the sport leagues naming it, and knows an id from an unknown one', async () => {
    const prisma = getPrisma();
    const repository = new PrismaPlatformRatingProfileRepository(getAppPrisma());
    const stored = await prisma.platformRatingProfile.findMany({ select: { id: true, code: true }, orderBy: { code: 'asc' } });
    const named = await prisma.sportLeague.groupBy({ by: ['platformRatingProfileId'], _count: { _all: true } });

    const profiles = await repository.findAll();

    expect(profiles.map(({ id, code, sportLeagueCount }) => ({ id, code, sportLeagueCount }))).toEqual(stored.map((profile) => ({
      ...profile,
      sportLeagueCount: named.find((group) => group.platformRatingProfileId === profile.id)?._count._all ?? 0,
    })));
    expect(profiles.length).toBeGreaterThan(0);
    await expect(repository.exists(stored[0].id)).resolves.toBe(true);
    await expect(repository.exists(randomUUID())).resolves.toBe(false);
  });
});

describe('PrismaPlatformScoringProfileRepository', () => {
  it('lists every scoring profile by code with its weights and the sport leagues naming it, and knows an id from an unknown one', async () => {
    const prisma = getPrisma();
    const repository = new PrismaPlatformScoringProfileRepository(getAppPrisma());
    const stored = await prisma.platformScoringProfile.findMany({ select: { id: true, code: true, _count: { select: { weights: true } } }, orderBy: { code: 'asc' } });
    const named = await prisma.sportLeague.groupBy({ by: ['platformScoringProfileId'], _count: { _all: true } });

    const profiles = await repository.findAll();

    expect(profiles.map(({ id, code, weights, sportLeagueCount }) => ({ id, code, weightCount: weights.length, sportLeagueCount }))).toEqual(stored.map((profile) => ({
      id: profile.id,
      code: profile.code,
      weightCount: profile._count.weights,
      sportLeagueCount: named.find((group) => group.platformScoringProfileId === profile.id)?._count._all ?? 0,
    })));
    expect(profiles.length).toBeGreaterThan(0);
    await expect(repository.exists(stored[0].id)).resolves.toBe(true);
    await expect(repository.exists(randomUUID())).resolves.toBe(false);
  });
});

describe('PrismaPlatformPricingProfileRepository.findAll', () => {
  it('lists every pricing profile by name', async () => {
    const stored = await getPrisma().platformPricingProfile.findMany({ select: { id: true }, orderBy: { name: 'asc' } });

    const profiles = await new PrismaPlatformPricingProfileRepository(getAppPrisma()).findAll();

    expect(profiles.map((profile) => profile.id)).toEqual(stored.map((profile) => profile.id));
    expect(profiles.length).toBeGreaterThan(0);
  });
});

describe('PrismaPlatformRuntimeConfigRepository.findRecentChanges', () => {
  it('reads a setting\'s latest changes newest first up to the limit, and leaves out another setting\'s', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const repository = new PrismaPlatformRuntimeConfigRepository(getAppPrisma());
    const key = `test.settings.${randomUUID().slice(0, 8)}`;
    const other = `test.other.${randomUUID().slice(0, 8)}`;
    for (const value of [1, 2, 3]) {
      await repository.save({ configKey: key, configJson: { value }, changedById: admin.user.id });
    }
    await repository.save({ configKey: other, configJson: { value: 9 }, changedById: admin.user.id });

    const changes = await repository.findRecentChanges(key, 2);

    expect(changes.map((change) => [change.configKey, change.newJson])).toEqual([[key, { value: 3 }], [key, { value: 2 }]]);
  });
});

describe('PrismaChampionshipYearRepository.findAll', () => {
  it('lists every championship year newest first with its status', async () => {
    const stored = await getPrisma().championshipYear.findMany({ select: { id: true, status: true }, orderBy: { id: 'desc' } });

    const years = await new PrismaChampionshipYearRepository(getAppPrisma()).findAll();

    expect(years.map(({ year, status }) => ({ id: year, status }))).toEqual(stored);
    expect(years.length).toBeGreaterThan(0);
  });
});
