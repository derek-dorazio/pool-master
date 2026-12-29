/**
 * What names a platform profile, asked of its owner (#3999): how many sport leagues name each
 * profile of a kind (the sport catalog's) and how many event slots were tiered or priced with one
 * (the events'). The leagues and profiles are the test's own, against Postgres.
 */
import { expectDefined } from '../../support/expect-defined';
import { randomUUID } from 'node:crypto';
import { expect } from '@jest/globals';
import { FieldOrderBasis, PlatformTierProfileLastTier, Sport, SportEventStatus, TierProfileType } from '@poolmaster/shared/domain';
import type { ProfileTaken } from '@poolmaster/shared/db';
import { asWriteRoute, cleanupTestData, getPrisma, integrationAdapters, integrationOwners, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { expectAtMostStatements, recordStatements } from '../statement-log';
import { freshEventEdition } from '../../support/event-edition';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { createSlottedEvent } from '../../support/slotted-events';
import { sportPlay } from '../../support/sport-play';

const made = { tier: new Set<string>(), pricing: new Set<string>(), leagues: new Set<string>() };

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  const prisma = getPrisma();
  await cleanupTestData();
  await prisma.sportLeague.deleteMany({ where: { id: { in: [...made.leagues] } } });
  await prisma.platformTierProfile.deleteMany({ where: { id: { in: [...made.tier] } } });
  await prisma.platformPricingProfile.deleteMany({ where: { id: { in: [...made.pricing] } } });
  await teardownIntegrationTests();
});

const suffix = () => randomUUID().slice(0, 8).toUpperCase();

function written<T>(result: T | ProfileTaken): T {
  if (result === 'codeTaken' || result === 'nameTaken') throw new Error('expected the write to succeed, but another profile has its code or name');
  return result;
}

async function tierProfile() {
  const code = `TEST_${suffix()}`;
  const profile = written(await asWriteRoute(() => integrationOwners().profiles.platformTierProfiles.create({
    code, name: code, description: 'A profile for this test.', type: TierProfileType.EQUAL_GROUPS, sources: [FieldOrderBasis.ODDS], tierCount: 2, tierSize: 2, lastTier: PlatformTierProfileLastTier.ALL_REMAINING, lastTierMax: null,
  })));
  made.tier.add(profile.id);
  return profile;
}

async function pricingProfile() {
  const code = `TEST_${suffix()}`;
  const profile = written(await asWriteRoute(() => integrationOwners().profiles.platformPricingProfiles.create({
    code, name: code, description: 'A profile for this test.', sources: [FieldOrderBasis.ODDS], salaryCap: 50_000, unit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 4,
  })));
  made.pricing.add(profile.id);
  return profile;
}

/** A golf league of the test's own, naming what `profiles` names. */
async function league(profiles: { platformTierProfileId?: string; platformPricingProfileId?: string; platformScoringProfileId?: string; platformRatingProfileId?: string; platformLockProfileId?: string }) {
  const prisma = getPrisma();
  const golf = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.GOLF } });
  const row = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), sportId: golf.id, name: `Naming tour ${suffix()}`, ...profiles },
  });
  made.leagues.add(row.id);
  return row;
}

describe('PrismaSportLeagueRepository counts the leagues naming a profile', () => {
  it('counts the leagues naming each tier and pricing profile asked about in one statement each, leaving out one no league names and one not asked about', async () => {
    const [named, unnamed, unasked] = [await tierProfile(), await tierProfile(), await tierProfile()];
    const [priced, unpriced] = [await pricingProfile(), await pricingProfile()];
    await league({ platformTierProfileId: named.id, platformPricingProfileId: priced.id });
    await league({ platformTierProfileId: named.id });
    await league({ platformTierProfileId: unasked.id });
    const { sportLeagues } = integrationAdapters();

    const tiers = await recordStatements(() => sportLeagues.countNamingTierProfiles([named.id, unnamed.id]));
    const pricing = await recordStatements(() => sportLeagues.countNamingPricingProfiles([priced.id, unpriced.id]));

    expect(tiers.result).toEqual(new Map([[named.id, 2]]));
    expect(pricing.result).toEqual(new Map([[priced.id, 1]]));
    expectAtMostStatements(tiers.statements, 1);
    expectAtMostStatements(pricing.statements, 1);
  });

  it('counts the leagues naming each scoring, rating and lock profile, as the leagues\' own rows do', async () => {
    const prisma = getPrisma();
    const [scoring, rating, lock] = await Promise.all([
      prisma.platformScoringProfile.findMany({ select: { id: true, _count: { select: { sportLeagues: true } } } }),
      prisma.platformRatingProfile.findMany({ select: { id: true, _count: { select: { sportLeagues: true } } } }),
      prisma.platformLockProfile.findMany({ select: { id: true, _count: { select: { sportLeagues: true } } } }),
    ]);
    const stored = (rows: typeof scoring) => new Map(rows.filter((row) => row._count.sportLeagues > 0).map((row) => [row.id, row._count.sportLeagues]));
    const ids = (rows: typeof scoring) => rows.map((row) => row.id);
    const { sportLeagues } = integrationAdapters();

    await expect(sportLeagues.countNamingScoringProfiles(ids(scoring))).resolves.toEqual(stored(scoring));
    await expect(sportLeagues.countNamingRatingProfiles(ids(rating))).resolves.toEqual(stored(rating));
    await expect(sportLeagues.countNamingLockProfiles(ids(lock))).resolves.toEqual(stored(lock));
    expect(stored(scoring).size).toBeGreaterThan(0);
    expect(stored(rating).size).toBeGreaterThan(0);
    expect(stored(lock).size).toBeGreaterThan(0);
  });

  it('answers none for no profiles, reading nothing', async () => {
    const { sportLeagues } = integrationAdapters();

    const { result, statements } = await recordStatements(() => Promise.all([
      sportLeagues.countNamingTierProfiles([]), sportLeagues.countNamingPricingProfiles([]), sportLeagues.countNamingScoringProfiles([]),
      sportLeagues.countNamingRatingProfiles([]), sportLeagues.countNamingLockProfiles([]),
    ]));

    expect(result.every((each) => each.size === 0)).toBe(true);
    expectAtMostStatements(statements, 0);
  });
});

describe('PrismaSportLeagueRepository.findAddresses', () => {
  it('reads each league\'s name, URL segment and sport\'s URL segment in one read, leaving out an unknown id', async () => {
    const prisma = getPrisma();
    const [nfl, tour] = [await prisma.sportLeague.findFirstOrThrow({ where: { urlSegment: 'nfl' } }), await league({})];

    const addresses = await integrationAdapters().sportLeagues.findAddresses([nfl.id, tour.id, nfl.id, randomUUID()]);

    expect(addresses).toEqual(new Map([
      [nfl.id, { name: nfl.name, sport: Sport.FOOTBALL, sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl' }],
      [tour.id, { name: tour.name, sport: Sport.GOLF, sportUrlSegment: 'golf', sportLeagueUrlSegment: tour.urlSegment }],
    ]));
    await expect(integrationAdapters().sportLeagues.findAddresses([])).resolves.toEqual(new Map());
  });
});

describe('PrismaPlatformTierProfileRepository.findLayoutsByIds (#3993)', () => {
  it('answers each profile\'s layout as a read of the whole profile has it, with none of its name or sources, once however often it is named, in the same statements for one as for several, leaving out an unknown id and reading nothing for none', async () => {
    const [first, second] = [await tierProfile(), await tierProfile()];
    const { platformTierProfiles } = integrationOwners().profiles;

    const one = await recordStatements(() => platformTierProfiles.findLayoutsByIds([first.id]));
    const several = await recordStatements(() => platformTierProfiles.findLayoutsByIds([first.id, second.id, first.id, randomUUID()]));
    const none = await recordStatements(() => platformTierProfiles.findLayoutsByIds([]));

    expect(new Set(several.result.map(({ id }) => id))).toEqual(new Set([first.id, second.id]));
    for (const layout of several.result) {
      const { sources, ...rest } = expectDefined(await platformTierProfiles.findById(layout.id));
      expect(sources.length).toBeGreaterThan(0);
      expect(rest).toMatchObject(layout);
      for (const left of ['name', 'sources']) expect(layout).not.toHaveProperty(left);
    }
    expect(several.statements.some(({ sql }) => sql.includes('sources'))).toBe(false);
    expect([several.result.length, several.statements.length]).toEqual([2, one.statements.length]);
    expect(none).toMatchObject({ result: [], statements: [] });
  });
});

describe('the event slots recording a profile', () => {
  it('counts the slots tiered with a tier profile and those priced with a pricing profile, and none for another profile', async () => {
    const prisma = getPrisma();
    const [tier, otherTier, pricing, otherPricing] = [await tierProfile(), await tierProfile(), await pricingProfile(), await pricingProfile()];
    const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), status: SportEventStatus.DRAFT, name: `Tiered ${suffix()}`, slots: [{ startsAt: new Date('2030-04-10T12:00:00.000Z') }] });
    await prisma.sportEventSlot.updateMany({ where: { sportEventId: event.id }, data: { platformTierProfileId: tier.id, platformPricingProfileId: pricing.id, salaryCap: 50_000, pricingUnit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 4 } });
    const { sportEventSlotTiers, sportEventSlotParticipantValuations } = integrationAdapters();

    await expect(sportEventSlotTiers.countSlotsNamingTierProfile(tier.id)).resolves.toBe(1);
    await expect(sportEventSlotTiers.countSlotsNamingTierProfile(otherTier.id)).resolves.toBe(0);
    await expect(sportEventSlotParticipantValuations.countSlotsNamingPricingProfile(pricing.id)).resolves.toBe(1);
    await expect(sportEventSlotParticipantValuations.countSlotsNamingPricingProfile(otherPricing.id)).resolves.toBe(0);
    // The slot's foreign key keeps the profile, which no league names.
    await expect(asWriteRoute(() => integrationOwners().profiles.platformTierProfiles.deleteUnlessUsed(tier.id))).resolves.toBe('IN_USE');
  });
});

describe('PrismaContestConfigTemplateRepository.findByIds', () => {
  it('reads the setups with these ids, switched off or on, with an unknown id left out, and none for no ids', async () => {
    const stored = await getPrisma().contestConfigTemplate.findMany({ take: 2, select: { id: true, templateKey: true } });
    const { contestConfigTemplates } = integrationAdapters();

    const found = await contestConfigTemplates.findByIds([...stored.map((row) => row.id), randomUUID()]);

    expect(new Map(found.map((row) => [row.id, row.templateKey]))).toEqual(new Map(stored.map((row) => [row.id, row.templateKey])));
    expect(found).toHaveLength(2);
    await expect(contestConfigTemplates.findByIds([])).resolves.toEqual([]);
  });
});
