import { expect } from '@jest/globals';
import type { PlatformPricingProfileWrite, PlatformTierProfileWrite, ProfileRepository } from '@poolmaster/shared/db';
import { FieldOrderBasis, PlatformTierProfileLastTier, TierProfileType, type PlatformPricingProfile, type PlatformTierProfile } from '@poolmaster/shared/domain';
import {
  PLATFORM_PRICING_PROFILE_KIND,
  ProfileService,
  PLATFORM_TIER_PROFILE_KIND,
} from '../../../packages/core-api/src/modules/profiles/profile-service';
import { fakeLogger } from '../../support/fake-logger';

// The root admin's tier and pricing profiles (#1844): one service for both kinds, against an
// in-memory repository. What the adapters do with a write is asserted against Postgres in
// profile-repositories.integration.

const T0 = new Date('2026-01-01T00:00:00.000Z');

type TierWrite = PlatformTierProfileWrite;
type PricingWrite = PlatformPricingProfileWrite;
type EqualGroupsWrite = Extract<TierWrite, { type: typeof TierProfileType.EQUAL_GROUPS }>;

const ODDS_FIRST = [FieldOrderBasis.ODDS, FieldOrderBasis.SEED, FieldOrderBasis.RANKING];
const SEED_FIRST = [FieldOrderBasis.SEED, FieldOrderBasis.ODDS, FieldOrderBasis.RANKING];

const SIX_OF_TEN: EqualGroupsWrite = { code: 'TIERS_6_OF_10', name: '6 tiers of 10', description: 'A profile for this test.', sources: ODDS_FIRST, type: TierProfileType.EQUAL_GROUPS, tierCount: 6, tierSize: 10, lastTier: PlatformTierProfileLastTier.ALL_REMAINING, lastTierMax: null };
const STANDARD: PricingWrite = { code: 'STANDARD', name: 'Standard', description: 'A profile for this test.', sources: ODDS_FIRST, salaryCap: 50_000, unit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 4 };

/**
 * Profiles in a list: how many leagues name each by id in `uses`, and how many event slots in `slotUses`.
 */
function memoryProfiles<TProfile extends { id: string; code: string; name: string }, TWrite extends { code: string; name: string }>(
  build: (id: string, write: TWrite) => TProfile,
) {
  const rows: TProfile[] = [];
  const uses = new Map<string, number>();
  const slotUses = new Map<string, number>();
  let sequence = 0;
  const repo: ProfileRepository<TProfile, TWrite> = {
    findAll: async () => [...rows].sort((left, right) => left.name.localeCompare(right.name)),
    findById: async (id) => rows.find((row) => row.id === id) ?? null,
    findBySportLeague: async () => null,
    // The unique indexes on code and name, as the adapter answers them.
    create: async (write) => {
      if (rows.some((row) => row.code === write.code)) return 'codeTaken';
      if (rows.some((row) => row.name === write.name)) return 'nameTaken';
      const row = build(`profile-${++sequence}`, write);
      rows.push(row);
      return row;
    },
    deleteUnlessUsed: async (id) => {
      const index = rows.findIndex((row) => row.id === id);
      if (index < 0) return 'NOT_FOUND';
      if ((uses.get(id) ?? 0) + (slotUses.get(id) ?? 0) > 0) return 'IN_USE';
      rows.splice(index, 1);
      return 'DELETED';
    },
  };
  /** How many leagues, and event slots, name a profile: the sport catalog's and the events' answers. */
  const counts = {
    countSportLeagues: async (ids: readonly string[]) => new Map([...uses].filter(([id]) => ids.includes(id))),
    countEventSlots: async (id: string) => slotUses.get(id) ?? 0,
  };
  return { repo, rows, uses, slotUses, counts };
}

function tierService() {
  const store = memoryProfiles<PlatformTierProfile, TierWrite>((id, write) => ({ id, ...write, sources: [...write.sources], createdAt: T0, updatedAt: T0 }));
  const logger = fakeLogger();
  return { ...store, logger, service: new ProfileService({ profiles: store.repo, ...store.counts, kind: PLATFORM_TIER_PROFILE_KIND, logger }) };
}

function pricingService() {
  const store = memoryProfiles<PlatformPricingProfile, PricingWrite>((id, write) => ({ id, ...write, sources: [...write.sources], createdAt: T0, updatedAt: T0 }));
  return { ...store, service: new ProfileService({ profiles: store.repo, ...store.counts, kind: PLATFORM_PRICING_PROFILE_KIND }) };
}

describe('ProfileService — tier profiles', () => {
  it('creates a profile with no sport league naming it yet, and lists every profile by name with how many leagues name each', async () => {
    const { service, uses } = tierService();
    const created = await service.create(SIX_OF_TEN);
    await service.create({ ...SIX_OF_TEN, code: 'TIERS_4_OF_16', name: '4 tiers of 16', description: 'A profile for this test.', tierCount: 4, tierSize: 16 });
    uses.set(created.profile.id, 3);

    expect(created.sportLeagueCount).toBe(0);
    expect((await service.list()).map(({ profile, sportLeagueCount }) => [profile.name, sportLeagueCount])).toEqual([
      ['4 tiers of 16', 0],
      ['6 tiers of 10', 3],
    ]);
  });

  it('refuses a capped last tier with no maximum, or a maximum on one that takes everyone left, with 422 PLATFORM_TIER_PROFILE_INVALID, creating nothing', async () => {
    const { service, rows } = tierService();

    await expect(service.create({ ...SIX_OF_TEN, lastTier: PlatformTierProfileLastTier.CAPPED }))
      .rejects.toMatchObject({ code: 'PLATFORM_TIER_PROFILE_INVALID', statusCode: 422 });
    await expect(service.create({ ...SIX_OF_TEN, lastTierMax: 12 }))
      .rejects.toMatchObject({ code: 'PLATFORM_TIER_PROFILE_INVALID', statusCode: 422 });
    expect(rows).toEqual([]);
  });

  it('refuses a second profile with a name already taken with 409 PLATFORM_TIER_PROFILE_NAME_TAKEN', async () => {
    const { service, rows } = tierService();
    await service.create(SIX_OF_TEN);

    await expect(service.create({ ...SIX_OF_TEN, code: 'TIERS_6_OF_8', tierSize: 8 })).rejects.toMatchObject({ code: 'PLATFORM_TIER_PROFILE_NAME_TAKEN', statusCode: 409 });
    expect(rows).toHaveLength(1);
  });

  it('refuses a second profile with a code already taken with 409 PLATFORM_TIER_PROFILE_CODE_TAKEN', async () => {
    const { service, rows } = tierService();
    await service.create(SIX_OF_TEN);
    await service.create({ ...SIX_OF_TEN, code: 'TIERS_6_OF_8', name: '6 tiers of 8', description: 'A profile for this test.', tierSize: 8 });

    await expect(service.create({ ...SIX_OF_TEN, name: 'Another name' })).rejects.toMatchObject({ code: 'PLATFORM_TIER_PROFILE_CODE_TAKEN', statusCode: 409 });
    expect(rows.map((row) => row.code)).toEqual(['TIERS_6_OF_10', 'TIERS_6_OF_8']);
  });

  it('creates a ranges profile ordered by seed first, with its ranges', async () => {
    const { service } = tierService();
    const ranges = [{ tierNumber: 1, fromValue: 1, toValue: 1 }, { tierNumber: 2, fromValue: 2, toValue: 4 }, { tierNumber: 3, fromValue: 5, toValue: null }];

    const created = await service.create({ code: 'PLAYOFF_SEEDS_1_4_REST', name: 'Playoff seeds', description: 'A profile for this test.', sources: SEED_FIRST, type: TierProfileType.RANGES, ranges });

    expect(created.profile).toMatchObject({ type: 'RANGES', sources: SEED_FIRST, ranges });
  });

  it('refuses (422 PLATFORM_TIER_PROFILE_INVALID) a ranges profile with a gap between two tiers, creating nothing', async () => {
    const { service, rows } = tierService();
    const ranges = [{ tierNumber: 1, fromValue: 1, toValue: 1 }, { tierNumber: 2, fromValue: 3, toValue: null }];

    await expect(service.create({ code: 'GAPPED', name: 'Gapped', description: 'A profile for this test.', sources: SEED_FIRST, type: TierProfileType.RANGES, ranges }))
      .rejects.toMatchObject({ code: 'PLATFORM_TIER_PROFILE_INVALID', statusCode: 422 });
    expect(rows).toEqual([]);
  });

  it('deletes a profile no sport league names', async () => {
    const { service, rows, logger } = tierService();
    const { profile } = await service.create(SIX_OF_TEN);

    await service.delete(profile.id);

    expect(rows).toEqual([]);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ profileId: profile.id }), 'Deleted profile');
  });

  it('refuses to delete a profile any sport league names with 409 PLATFORM_TIER_PROFILE_IN_USE, saying how many, and keeps it', async () => {
    const { service, rows, uses } = tierService();
    const { profile } = await service.create(SIX_OF_TEN);
    uses.set(profile.id, 2);

    await expect(service.delete(profile.id)).rejects.toMatchObject({
      code: 'PLATFORM_TIER_PROFILE_IN_USE', statusCode: 409, message: expect.stringContaining('named by 2 sport leagues'),
    });
    uses.set(profile.id, 1);
    await expect(service.delete(profile.id)).rejects.toMatchObject({ message: expect.stringContaining('named by 1 sport league or event tier set,') });
    expect(rows).toHaveLength(1);
  });

  it('refuses to delete a profile only event slots record, counting the slots with the leagues in its message', async () => {
    const { service, rows, uses, slotUses } = tierService();
    const { profile } = await service.create(SIX_OF_TEN);
    slotUses.set(profile.id, 1);

    await expect(service.delete(profile.id)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('named by 1 sport league or event tier set,') });
    uses.set(profile.id, 2);
    await expect(service.delete(profile.id)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('named by 3 sport leagues or event tier sets,') });
    expect(rows).toHaveLength(1);
  });

  it('answers a delete of an unknown profile with 404 PLATFORM_TIER_PROFILE_NOT_FOUND', async () => {
    const { service } = tierService();

    await expect(service.delete('profile-gone')).rejects.toMatchObject({ code: 'PLATFORM_TIER_PROFILE_NOT_FOUND', statusCode: 404 });
  });
});

describe('ProfileService — pricing profiles', () => {
  it('creates a pricing profile and refuses one whose floor share is above its top share with 422 PLATFORM_PRICING_PROFILE_INVALID', async () => {
    const { service, rows } = pricingService();

    await expect(service.create(STANDARD)).resolves.toMatchObject({ profile: STANDARD, sportLeagueCount: 0 });
    await expect(service.create({ ...STANDARD, name: 'Upside down', floorSharePercent: 30 }))
      .rejects.toMatchObject({ code: 'PLATFORM_PRICING_PROFILE_INVALID', statusCode: 422 });
    expect(rows).toHaveLength(1);
  });

  it('answers pricing profiles\' own codes: 409 PLATFORM_PRICING_PROFILE_NAME_TAKEN, 404 PLATFORM_PRICING_PROFILE_NOT_FOUND and 409 PLATFORM_PRICING_PROFILE_IN_USE', async () => {
    const { service, uses } = pricingService();
    const { profile } = await service.create(STANDARD);
    uses.set(profile.id, 1);

    await expect(service.create({ ...STANDARD, code: 'STANDARD_2' })).rejects.toMatchObject({ code: 'PLATFORM_PRICING_PROFILE_NAME_TAKEN', statusCode: 409 });
    await expect(service.create({ ...STANDARD, name: 'Standard 2' })).rejects.toMatchObject({ code: 'PLATFORM_PRICING_PROFILE_CODE_TAKEN', statusCode: 409 });
    await expect(service.delete('profile-gone')).rejects.toMatchObject({ code: 'PLATFORM_PRICING_PROFILE_NOT_FOUND', statusCode: 404 });
    await expect(service.delete(profile.id)).rejects.toMatchObject({ code: 'PLATFORM_PRICING_PROFILE_IN_USE', statusCode: 409 });
  });

});
