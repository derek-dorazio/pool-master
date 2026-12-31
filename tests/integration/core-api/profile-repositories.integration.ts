/**
 * Tier and pricing profiles (#1844) against real Postgres: what the migration made of the old
 * per-sport layouts, league overrides and Budget pricing settings, and what the adapters read and
 * write, a profile a sport league names refused deletion.
 */
import { randomUUID } from 'node:crypto';
import { FieldOrderBasis, Sport, PlatformTierProfileLastTier, TierProfileType } from '@poolmaster/shared/domain';
import { eachCallAsWriteRoute, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { SPORT_PLATFORM_TIER_PROFILE_CODE, sportLeagueRowDefaults } from '../../support/league-profiles';
import { expectDefined } from '../../support/expect-defined';
import type { ProfileTaken } from '@poolmaster/shared/db';
import { sportPlay } from '../../support/sport-play';
import { enUS, type ProfileDisplayEntry, type ProfileDisplayStrings } from '@poolmaster/shared/display-strings';

const made = { platformTierProfileIds: new Set<string>(), platformPricingProfileIds: new Set<string>(), sportLeagueIds: new Set<string>() };

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  const prisma = getPrisma();
  await prisma.sportLeague.deleteMany({ where: { id: { in: [...made.sportLeagueIds] } } });
  await prisma.platformTierProfile.deleteMany({ where: { id: { in: [...made.platformTierProfileIds] } } });
  await prisma.platformPricingProfile.deleteMany({ where: { id: { in: [...made.platformPricingProfileIds] } } });
  await teardownIntegrationTests();
});

/** A name no reference profile has. */
function uniqueName(label: string): string {
  return `${label} ${randomUUID().slice(0, 8)}`;
}

/** A code no reference profile has. */
function uniqueCode(): string {
  return `TEST_${randomUUID().slice(0, 8).toUpperCase().replaceAll('-', '_')}`;
}

/** The id an earlier baseline gave the "6 tiers of 5" profile, which a later migration deleted. */
const OLD_STAT_POOL_PLATFORM_TIER_PROFILE_ID = '3ab96023-4255-43c1-ab20-f4c79ae926ec';

const STANDARD_VALUES = { salaryCap: 50_000, unit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 4 };
const ODDS_FIRST = [FieldOrderBasis.ODDS, FieldOrderBasis.SEED, FieldOrderBasis.RANKING];
const SEED_FIRST = [FieldOrderBasis.SEED, FieldOrderBasis.ODDS, FieldOrderBasis.RANKING];
const EQUAL_GROUPS = { type: TierProfileType.EQUAL_GROUPS, sources: ODDS_FIRST } as const;
const SEED_RANGES = [{ tierNumber: 1, fromValue: 1, toValue: 2 }, { tierNumber: 2, fromValue: 3, toValue: 4 }, { tierNumber: 3, fromValue: 5, toValue: null }];

/** The tier profile the template review's migration (#2164) gave each playoff, by URL segment. */
const PROFILES_FROM_THE_TEMPLATE_REVIEW: Record<string, string> = {
  ncaamf: 'SEEDS_4_8_12',
  nba: 'SEEDS_2_5_REST',
  nhl: 'SEEDS_2_4_REST',
  mlb: 'SEEDS_2_4_REST',
  mls: 'SEEDS_3_6_REST',
  ncaamb: 'REGION_SEED_LINES_4',
  ncaawb: 'REGION_SEED_LINES_4',
  ncaamh: 'REGION_SEEDS_EACH',
  'world-cup': 'TIERS_4_OF_8_BY_ODDS',
  'womens-world-cup': 'TIERS_4_OF_4_BY_ODDS',
  euro: 'TIERS_4_OF_4_BY_ODDS',
  'copa-america': 'TIERS_4_OF_4_BY_ODDS',
  ucl: 'TIERS_4_OF_4_BY_ODDS',
};
/** The seeded playoffs among them, priced by seed as the NFL is. */
const PRICED_BY_SEED_FROM_THE_TEMPLATE_REVIEW = ['ncaamf', 'nba', 'nhl', 'mlb', 'mls', 'ncaamb', 'ncaawb', 'ncaamh'];

describe('The migration to tier and pricing profiles', () => {
  it('points every seeded sport league at its old layout, its sport\'s or the PWHL\'s own count of two, but the NFL at its playoff seed ranges (#2160) and the playoffs the template review profiled (#2164)', async () => {
    const leagues = await getPrisma().sportLeague.findMany({
      include: { sport: true, platformTierProfile: true },
      orderBy: [{ sport: { sport: 'asc' } }, { name: 'asc' }],
    });
    const overrides: Record<string, string> = { pwhl: 'TIERS_2_OF_2', nfl: 'SEEDS_2_4_REST', ...PROFILES_FROM_THE_TEMPLATE_REVIEW };

    const mismatched = leagues.flatMap((league) => {
      const expected = overrides[league.urlSegment] ?? SPORT_PLATFORM_TIER_PROFILE_CODE[league.sport.sport];
      return league.platformTierProfile.code === expected ? [] : [`${league.sport.sport} ${league.name}: ${league.platformTierProfile.code}, expected ${expected}`];
    });

    expect(leagues.length).toBeGreaterThan(30);
    expect(mismatched).toEqual([]);
  });

  it('gives every seeded tier and pricing profile a description, and every seeded code its name and line in the display strings (#2194)', async () => {
    const prisma = getPrisma();
    const [tiers, pricing] = await Promise.all([
      prisma.platformTierProfile.findMany({ where: { code: { not: { startsWith: 'TEST_' } } }, select: { code: true, description: true } }),
      prisma.platformPricingProfile.findMany({ where: { code: { not: { startsWith: 'TEST_' } } }, select: { code: true, description: true } }),
    ]);
    const unseeded = (section: 'tierProfile' | 'pricingProfile', rows: Array<{ code: string; description: string }>) => {
      const words: ProfileDisplayStrings = enUS[section];
      return rows
        .filter(({ code, description }) => {
          const entry: ProfileDisplayEntry | null = Object.hasOwn(words, code) ? words[code] : null;
          return description.trim() === '' || description.startsWith('Added by a root admin') || entry === null || !entry.name.trim() || !entry.description.trim();
        })
        .map(({ code }) => `${section}.${code}`);
    };

    // 18 once the layouts no league names went (#4358, #4367).
    expect(tiers.length).toBe(18);
    expect(pricing.length).toBe(3);
    expect([...unseeded('tierProfile', tiers), ...unseeded('pricingProfile', pricing)]).toEqual([]);
  });

  it('names and codes each equal-groups profile that orders by odds, seed and rank for its count and size, its last tier taking everyone left', async () => {
    const profiles = await getPrisma().platformTierProfile.findMany({ where: { type: 'EQUAL_GROUPS', AND: ODDS_FIRST.map((basis) => ({ sources: { some: { basis } } })), code: { not: { startsWith: 'TEST_' } } } });

    expect(profiles.map((profile) => profile.code).sort()).toEqual([
      'TIERS_2_OF_2', 'TIERS_3_OF_3', 'TIERS_4_OF_16', 'TIERS_4_OF_4', 'TIERS_4_OF_6', 'TIERS_5_OF_10', 'TIERS_5_OF_8', 'TIERS_6_OF_10', 'TIERS_6_OF_8',
    ]);
    for (const profile of profiles) {
      expect(profile).toMatchObject({
        code: `TIERS_${profile.tierCount}_OF_${profile.tierSize}`,
        name: `${profile.tierCount} tiers of ${profile.tierSize}`,
        lastTier: 'ALL_REMAINING',
        lastTierMax: null,
      });
    }
  });

  it('leaves out the old stat pools\' six-of-five profile, which no sport league names since the old Clutch Card leagues went (#2059)', async () => {
    await expect(getPrisma().platformTierProfile.findUnique({ where: { id: OLD_STAT_POOL_PLATFORM_TIER_PROFILE_ID } })).resolves.toBeNull();
  });

  it('makes Standard and Small pricing profiles from the Budget pricing settings\' defaults, points every sport league at Standard but those priced by seed, and drops the settings group', async () => {
    const prisma = getPrisma();
    const [standard, small] = await Promise.all([
      prisma.platformPricingProfile.findUniqueOrThrow({ where: { code: 'STANDARD' } }),
      prisma.platformPricingProfile.findUniqueOrThrow({ where: { code: 'SMALL' } }),
    ]);

    expect(standard).toMatchObject({ name: 'Standard', ...STANDARD_VALUES });
    expect(small).toMatchObject({ name: 'Small', ...STANDARD_VALUES, salaryCap: 5000, unit: 10 });
    await expect(prisma.sportLeague.count({ where: { platformPricingProfileId: { not: standard.id }, id: { notIn: [...made.sportLeagueIds] }, urlSegment: { notIn: ['nfl', ...PRICED_BY_SEED_FROM_THE_TEMPLATE_REVIEW] } } })).resolves.toBe(0);
    await expect(prisma.platformRuntimeConfig.count({ where: { configKey: 'BUDGET_PRICING_CONFIG' } })).resolves.toBe(0);
  });

  it('gives every existing profile the sources odds, seed, rank, and the NFL a seed-ranges tier profile and Standard prices by seed, both starting with seed (#2160)', async () => {
    const prisma = getPrisma();
    const sourcesOf = (rows: { basis: string }[]) => rows.map(({ basis }) => basis);
    const nfl = await prisma.sportLeague.findFirstOrThrow({
      where: { urlSegment: 'nfl' },
      include: {
        platformTierProfile: { include: { sources: { orderBy: { orderIndex: 'asc' } }, ranges: { orderBy: { tierNumber: 'asc' } } } },
        platformPricingProfile: { include: { sources: { orderBy: { orderIndex: 'asc' } } } },
      },
    });
    const standard = await prisma.platformPricingProfile.findUniqueOrThrow({ where: { code: 'STANDARD' }, include: { sources: { orderBy: { orderIndex: 'asc' } } } });
    const golfTiers = await prisma.platformTierProfile.findUniqueOrThrow({ where: { code: 'TIERS_6_OF_10' }, include: { sources: { orderBy: { orderIndex: 'asc' } } } });

    expect(sourcesOf(standard.sources)).toEqual(ODDS_FIRST);
    expect([golfTiers.type, sourcesOf(golfTiers.sources)]).toEqual(['EQUAL_GROUPS', ODDS_FIRST]);
    expect(nfl.platformTierProfile).toMatchObject({ code: 'SEEDS_2_4_REST', type: 'RANGES', tierCount: null, tierSize: null, lastTier: null, lastTierMax: null });
    expect(nfl.platformTierProfile.ranges.map(({ tierNumber, fromValue, toValue }) => ({ tierNumber, fromValue, toValue }))).toEqual(SEED_RANGES);
    expect(sourcesOf(nfl.platformTierProfile.sources)).toEqual(SEED_FIRST);
    expect(nfl.platformPricingProfile).toMatchObject({ code: 'STANDARD_BY_SEED', ...STANDARD_VALUES });
    expect(sourcesOf(nfl.platformPricingProfile.sources)).toEqual(SEED_FIRST);
  });
});

/** A write the test expects to succeed: its profile, failing the test on `'codeTaken'` or `'nameTaken'`. */
function written<T>(result: T | ProfileTaken): T {
  if (result === 'codeTaken' || result === 'nameTaken') throw new Error('expected the write to succeed, but another profile has its code or name');
  return result;
}

describe('PrismaPlatformTierProfileRepository', () => {
  it('creates, finds by id and lists a profile, a capped one reading back its cap', async () => {
    const repo = eachCallAsWriteRoute(integrationOwners().profiles.platformTierProfiles, ['create', 'deleteUnlessUsed']);
    const name = uniqueName('Capped');
    const code = uniqueCode();
    const created = written(await repo.create({ code, name, description: 'A profile for this test.', ...EQUAL_GROUPS, tierCount: 6, tierSize: 10, lastTier: PlatformTierProfileLastTier.CAPPED, lastTierMax: 15 }));
    made.platformTierProfileIds.add(created.id);

    await expect(repo.findById(created.id)).resolves.toMatchObject({ code, name, description: 'A profile for this test.', lastTier: 'CAPPED', lastTierMax: 15 });
    const all = await repo.findAll();
    expect(all.map((profile) => profile.name)).toEqual([...all.map((profile) => profile.name)].sort((left, right) => left.localeCompare(right)));
    expect(all.some((profile) => profile.id === created.id)).toBe(true);
  });

  it('creates a ranges profile with its sources and ranges and no equal-groups columns', async () => {
    const repo = eachCallAsWriteRoute(integrationOwners().profiles.platformTierProfiles, ['create', 'deleteUnlessUsed']);
    const code = uniqueCode();
    const name = uniqueName('Seed ranges');
    const created = written(await repo.create({ code, name, description: 'A profile for this test.', type: TierProfileType.RANGES, sources: SEED_FIRST, ranges: SEED_RANGES }));
    made.platformTierProfileIds.add(created.id);

    await expect(repo.findById(created.id)).resolves.toEqual(expect.objectContaining({ type: 'RANGES', sources: SEED_FIRST, ranges: SEED_RANGES }));
    await expect(getPrisma().platformTierProfileRange.count({ where: { platformTierProfileId: created.id } })).resolves.toBe(SEED_RANGES.length);
    await expect(getPrisma().platformTierProfile.findUniqueOrThrow({ where: { id: created.id }, select: { tierCount: true, tierSize: true } })).resolves.toEqual({ tierCount: null, tierSize: null });
  });

  it('refuses in the database a ranges profile that also sets a tier count, and an equal-groups profile with no tier count', async () => {
    const prisma = getPrisma();

    await expect(prisma.platformTierProfile.create({ data: { code: uniqueCode(), name: uniqueName('Both'), description: 'A profile for this test.', type: 'RANGES', tierCount: 3, tierSize: null, lastTier: null, lastTierMax: null } })).rejects.toThrow();
    await expect(prisma.platformTierProfile.create({ data: { code: uniqueCode(), name: uniqueName('Neither'), description: 'A profile for this test.', type: 'EQUAL_GROUPS', tierCount: null, tierSize: 3, lastTier: 'ALL_REMAINING', lastTierMax: null } })).rejects.toThrow();
  });

  it('refuses in the database a source listed twice on one profile', async () => {
    const repo = eachCallAsWriteRoute(integrationOwners().profiles.platformTierProfiles, ['create', 'deleteUnlessUsed']);
    const profile = written(await repo.create({ code: uniqueCode(), name: uniqueName('Twice'), description: 'A profile for this test.', ...EQUAL_GROUPS, tierCount: 2, tierSize: 2, lastTier: PlatformTierProfileLastTier.ALL_REMAINING, lastTierMax: null }));
    made.platformTierProfileIds.add(profile.id);

    await expect(getPrisma().platformTierProfileSource.create({ data: { platformTierProfileId: profile.id, orderIndex: 5, basis: 'ODDS' } })).rejects.toThrow();
  });

  it('refuses a capped last tier with no maximum in the database too', async () => {
    const prisma = getPrisma();

    await expect(prisma.platformTierProfile.create({ data: { code: uniqueCode(), name: uniqueName('No cap'), description: 'A profile for this test.', type: 'EQUAL_GROUPS', tierCount: 6, tierSize: 10, lastTier: 'CAPPED', lastTierMax: null } })).rejects.toThrow();
  });

  it('reads the tier profile a sport league names, one other leagues name too, and answers an unknown league with null', async () => {
    const prisma = getPrisma();
    const repo = eachCallAsWriteRoute(integrationOwners().profiles.platformTierProfiles, ['create', 'deleteUnlessUsed']);
    const profile = written(await repo.create({ code: uniqueCode(), name: uniqueName('Counted'), description: 'A profile for this test.', ...EQUAL_GROUPS, tierCount: 3, tierSize: 3, lastTier: PlatformTierProfileLastTier.ALL_REMAINING, lastTierMax: null }));
    made.platformTierProfileIds.add(profile.id);
    const golf = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.GOLF } });
    const leagues = await Promise.all([1, 2].map(async (index) => prisma.sportLeague.create({
      data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), platformTierProfileId: profile.id, sportId: golf.id, name: uniqueName(`Counted tour ${index}`) },
    })));
    leagues.forEach((league) => made.sportLeagueIds.add(league.id));

    await expect(repo.findBySportLeague(expectDefined(leagues[0]).id)).resolves.toMatchObject({ id: profile.id });
    await expect(repo.findBySportLeague(randomUUID())).resolves.toBeNull();
  });

  it('reads one tier profile\'s sources in the order they decide, another profile\'s left out, and null for an unknown id', async () => {
    const idOf = async (code: string) => (await getPrisma().platformTierProfile.findUniqueOrThrow({ where: { code }, select: { id: true } })).id;
    const { platformTierProfiles } = integrationOwners().profiles;

    await expect(platformTierProfiles.findSources(await idOf('TIERS_6_OF_10'))).resolves.toEqual(ODDS_FIRST);
    await expect(platformTierProfiles.findSources(await idOf('SEEDS_2_4_REST'))).resolves.toEqual(SEED_FIRST);
    await expect(platformTierProfiles.findSources(randomUUID())).resolves.toBeNull();
  });

  it('answers a create onto a name another tier profile has with nameTaken, writing nothing', async () => {
    const repo = eachCallAsWriteRoute(integrationOwners().profiles.platformTierProfiles, ['create', 'deleteUnlessUsed']);
    const layout = { ...EQUAL_GROUPS, tierCount: 3, tierSize: 3, lastTier: PlatformTierProfileLastTier.ALL_REMAINING, lastTierMax: null };
    const first = written(await repo.create({ code: uniqueCode(), name: uniqueName('Taken'), description: 'A profile for this test.', ...layout }));
    made.platformTierProfileIds.add(first.id);

    await expect(repo.create({ code: uniqueCode(), name: first.name, description: 'A profile for this test.', ...layout, tierSize: 4 })).resolves.toBe('nameTaken');
    await expect(repo.findAll()).resolves.toEqual(expect.not.arrayContaining([expect.objectContaining({ tierSize: 4, name: first.name })]));
  });

  it('answers a create onto a code another tier profile has with codeTaken, writing nothing', async () => {
    const repo = eachCallAsWriteRoute(integrationOwners().profiles.platformTierProfiles, ['create', 'deleteUnlessUsed']);
    const layout = { ...EQUAL_GROUPS, tierCount: 3, tierSize: 3, lastTier: PlatformTierProfileLastTier.ALL_REMAINING, lastTierMax: null };
    const first = written(await repo.create({ code: uniqueCode(), name: uniqueName('Coded'), description: 'A profile for this test.', ...layout }));
    made.platformTierProfileIds.add(first.id);

    await expect(repo.create({ code: first.code, name: uniqueName('Fresh'), description: 'A profile for this test.', ...layout })).resolves.toBe('codeTaken');
    await expect(getPrisma().platformTierProfile.count({ where: { code: first.code } })).resolves.toBe(1);
  });

  it('refuses a code that is not capital letters, digits and underscores in the database too', async () => {
    await expect(getPrisma().platformTierProfile.create({
      data: { code: 'six of ten', name: uniqueName('Bad code'), description: 'A profile for this test.', type: 'EQUAL_GROUPS', tierCount: 6, tierSize: 10, lastTier: 'ALL_REMAINING', lastTierMax: null },
    })).rejects.toThrow(/platform_tier_profiles_code_format/);
  });

  it('refuses to delete a profile a sport league names (IN_USE) and keeps it; deletes one none names (DELETED); answers an unknown one with NOT_FOUND', async () => {
    const prisma = getPrisma();
    const repo = eachCallAsWriteRoute(integrationOwners().profiles.platformTierProfiles, ['create', 'deleteUnlessUsed']);
    const used = written(await repo.create({ code: uniqueCode(), name: uniqueName('Used'), description: 'A profile for this test.', ...EQUAL_GROUPS, tierCount: 2, tierSize: 2, lastTier: PlatformTierProfileLastTier.ALL_REMAINING, lastTierMax: null }));
    const unused = written(await repo.create({ code: uniqueCode(), name: uniqueName('Unused'), description: 'A profile for this test.', ...EQUAL_GROUPS, tierCount: 2, tierSize: 2, lastTier: PlatformTierProfileLastTier.ALL_REMAINING, lastTierMax: null }));
    made.platformTierProfileIds.add(used.id);
    made.platformTierProfileIds.add(unused.id);
    const golf = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.GOLF } });
    const league = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), platformTierProfileId: used.id, sportId: golf.id, name: uniqueName('Using tour') } });
    made.sportLeagueIds.add(league.id);

    await expect(repo.deleteUnlessUsed(used.id)).resolves.toBe('IN_USE');
    await expect(repo.findById(used.id)).resolves.not.toBeNull();
    await expect(repo.deleteUnlessUsed(unused.id)).resolves.toBe('DELETED');
    await expect(repo.findById(unused.id)).resolves.toBeNull();
    await expect(repo.deleteUnlessUsed(randomUUID())).resolves.toBe('NOT_FOUND');
  });
});

describe('PrismaPlatformPricingProfileRepository', () => {
  it('creates and reads a pricing profile, and refuses to delete one a sport league names', async () => {
    const prisma = getPrisma();
    const repo = eachCallAsWriteRoute(integrationOwners().profiles.platformPricingProfiles, ['create', 'deleteUnlessUsed']);
    const name = uniqueName('Pricey');
    const code = uniqueCode();
    const profile = written(await repo.create({ code, name, description: 'A profile for this test.', sources: ODDS_FIRST, ...STANDARD_VALUES, steepness: 2.5 }));
    made.platformPricingProfileIds.add(profile.id);
    const golf = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.GOLF } });
    const league = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), platformPricingProfileId: profile.id, sportId: golf.id, name: uniqueName('Priced tour') } });
    made.sportLeagueIds.add(league.id);

    await expect(repo.findById(profile.id)).resolves.toMatchObject({ code, name, description: 'A profile for this test.', steepness: 2.5 });
    await expect(repo.findBySportLeague(league.id)).resolves.toMatchObject({ id: profile.id });
    await expect(repo.findBySportLeague(randomUUID())).resolves.toBeNull();
    await expect(repo.create({ code: uniqueCode(), name, description: 'A profile for this test.', sources: ODDS_FIRST, ...STANDARD_VALUES })).resolves.toBe('nameTaken');
    await expect(repo.create({ code, name: uniqueName('Recoded'), description: 'A profile for this test.', sources: ODDS_FIRST, ...STANDARD_VALUES })).resolves.toBe('codeTaken');
    await expect(repo.deleteUnlessUsed(profile.id)).resolves.toBe('IN_USE');
    await expect(repo.findById(profile.id)).resolves.not.toBeNull();
  });
});

describe('PrismaPlatformPricingProfileRepository.exists', () => {
  it('says a stored pricing profile exists and an unknown id does not', async () => {
    const standard = await getPrisma().platformPricingProfile.findUniqueOrThrow({ where: { code: 'STANDARD' }, select: { id: true } });
    const { platformPricingProfiles } = integrationOwners().profiles;

    await expect(platformPricingProfiles.exists(standard.id)).resolves.toBe(true);
    await expect(platformPricingProfiles.exists(randomUUID())).resolves.toBe(false);
  });
});

describe('PrismaPlatformPricingProfileRepository.findAll', () => {
  it('lists every pricing profile by name', async () => {
    const stored = await getPrisma().platformPricingProfile.findMany({ select: { id: true }, orderBy: { name: 'asc' } });

    const profiles = await eachCallAsWriteRoute(integrationOwners().profiles.platformPricingProfiles, ['create', 'deleteUnlessUsed']).findAll();

    expect(profiles.map((profile) => profile.id)).toEqual(stored.map((profile) => profile.id));
    expect(profiles.length).toBeGreaterThan(0);
  });
});
