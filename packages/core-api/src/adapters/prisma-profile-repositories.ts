/**
 * Prisma adapters for the tier and pricing profile ports (#1844): platform-level definitions each
 * sport league names one of. A handful of rows each, so every read is the whole table or one row.
 */

import { Prisma } from '@prisma/client';
import type {
  PlatformPricingProfileRepository,
  PlatformPricingProfileWrite,
  PlatformTierProfileRepository,
  PlatformTierProfileWrite,
  ProfileDeletion,
  ProfileTaken,
} from '@poolmaster/shared/db';
import { TierProfileType, type FieldOrderBasis, type PlatformPricingProfile, type PlatformTierProfile, type TierLayout, type TierProfileLayout } from '@poolmaster/shared/domain';
import { mayFailOnConstraint } from '../core/unit-of-work';
import { memoizedReadMany, ReadMemoKey } from '../core/request-read-memo';
import type { ClientFor } from '../composition/model-owners';

/** A profile's sources in list order, and a tier profile's ranges by tier: every read loads them with the profile. */
const SOURCES_IN_ORDER = { orderBy: { orderIndex: 'asc' }, select: { basis: true } } as const;
const RANGES_IN_ORDER = { orderBy: { tierNumber: 'asc' }, select: { tierNumber: true, fromValue: true, toValue: true } } as const;
const TIER_LAYOUT_SELECT = {
  id: true, type: true, tierCount: true, tierSize: true, lastTier: true, lastTierMax: true, ranges: RANGES_IN_ORDER,
} as const satisfies Prisma.PlatformTierProfileSelect;
const TIER_PROFILE_INCLUDE = {
  sources: SOURCES_IN_ORDER,
  ranges: RANGES_IN_ORDER,
} as const satisfies Prisma.PlatformTierProfileInclude;
const PRICING_PROFILE_INCLUDE = { sources: SOURCES_IN_ORDER } as const satisfies Prisma.PlatformPricingProfileInclude;

type TierLayoutRow = Prisma.PlatformTierProfileGetPayload<{ select: typeof TIER_LAYOUT_SELECT }>;
type PlatformTierProfileRow = Prisma.PlatformTierProfileGetPayload<{ include: typeof TIER_PROFILE_INCLUDE }>;
type PlatformPricingProfileRow = Prisma.PlatformPricingProfileGetPayload<{ include: typeof PRICING_PROFILE_INCLUDE }>;

/**
 * A tier profile row as the domain's layout union. The database check keeps the EQUAL_GROUPS
 * columns set exactly on EQUAL_GROUPS rows, so a null among them is a broken row.
 */
function toPlatformTierProfile(row: PlatformTierProfileRow): PlatformTierProfile {
  const identity = {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    sources: row.sources.map(({ basis }) => basis),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  return { ...identity, ...tierLayoutOf(row) };
}

/** A tier profile row's layout. */
function tierLayoutOf(row: TierLayoutRow): TierLayout {
  if (row.type === TierProfileType.RANGES) {
    return { type: TierProfileType.RANGES, ranges: row.ranges };
  }
  if (row.tierCount === null || row.tierSize === null || row.lastTier === null) {
    throw new Error(`Tier profile ${row.id} is EQUAL_GROUPS without its tier count, size or last tier.`);
  }
  return { type: TierProfileType.EQUAL_GROUPS, tierCount: row.tierCount, tierSize: row.tierSize, lastTier: row.lastTier, lastTierMax: row.lastTierMax };
}

function toPlatformPricingProfile(row: PlatformPricingProfileRow): PlatformPricingProfile {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    salaryCap: row.salaryCap,
    unit: row.unit,
    topSharePercent: row.topSharePercent,
    floorSharePercent: row.floorSharePercent,
    steepness: row.steepness,
    sources: row.sources.map(({ basis }) => basis),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** A source list as its rows, each at its place. */
function sourceRows(sources: readonly FieldOrderBasis[]): Array<{ orderIndex: number; basis: FieldOrderBasis }> {
  return sources.map((basis, orderIndex) => ({ orderIndex, basis }));
}

/**
 * Deletes a profile in one statement, letting the database say why it can't: the foreign key of a
 * row that names it (P2003), or no such row (P2025). Asking first would leave a window for a row to
 * name the profile between the question and the delete; the foreign key closes it.
 */
export async function deleteUnlessUsed(remove: () => Promise<unknown>): Promise<ProfileDeletion> {
  try {
    await mayFailOnConstraint(remove);
    return 'DELETED';
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) throw error;
    if (error.code === 'P2025') return 'NOT_FOUND';
    if (error.code === 'P2003') return 'IN_USE';
    throw error;
  }
}

/**
 * Runs a create, answering which unique index (P2002) refused it: `'codeTaken'` for the
 * code's, `'nameTaken'` for the name's. Two writes racing for one code or name both pass a
 * read-first check, so the index decides.
 */
async function unlessTaken<T>(write: () => Promise<T>): Promise<T | ProfileTaken> {
  try {
    return await mayFailOnConstraint(write);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      // Prisma names the refused unique index's columns as the error's target.
      return String(error.meta?.['target']).includes('code') ? 'codeTaken' : 'nameTaken';
    }
    throw error;
  }
}

export class PrismaPlatformTierProfileRepository implements PlatformTierProfileRepository {
  constructor(private readonly prisma: ClientFor<'profiles'>) {}

  async findAll(): Promise<PlatformTierProfile[]> {
    return (await this.prisma.platformTierProfile.findMany({ orderBy: { name: 'asc' }, include: TIER_PROFILE_INCLUDE })).map(toPlatformTierProfile);
  }

  async findById(id: string): Promise<PlatformTierProfile | null> {
    const row = await this.prisma.platformTierProfile.findUnique({ where: { id }, include: TIER_PROFILE_INCLUDE });
    return row ? toPlatformTierProfile(row) : null;
  }

  async findLayoutsByIds(ids: readonly string[]): Promise<TierProfileLayout[]> {
    if (ids.length === 0) return [];
    // Remembered with the event slots tiered with them, which each read of a slot's layout asks for.
    return memoizedReadMany(this.prisma, ReadMemoKey.sportEventTierProfiles, [...new Set(ids)], async (missing) => (
      await this.prisma.platformTierProfile.findMany({ where: { id: { in: [...missing] } }, select: TIER_LAYOUT_SELECT })).map((row) => ({ id: row.id, ...tierLayoutOf(row) })));
  }

  async findSources(id: string): Promise<FieldOrderBasis[] | null> {
    const row = await this.prisma.platformTierProfile.findUnique({ where: { id }, select: { sources: SOURCES_IN_ORDER } });
    return row === null ? null : row.sources.map(({ basis }) => basis);
  }

  async findBySportLeague(sportLeagueId: string): Promise<PlatformTierProfile | null> {
    // The league names exactly one, so the filter finds one row or, for an unknown league, none.
    const row = await this.prisma.platformTierProfile.findFirst({ where: { sportLeagues: { some: { id: sportLeagueId } } }, include: TIER_PROFILE_INCLUDE });
    return row ? toPlatformTierProfile(row) : null;
  }

  async create(input: PlatformTierProfileWrite): Promise<PlatformTierProfile | ProfileTaken> {
    return unlessTaken(async () => toPlatformTierProfile(await this.prisma.platformTierProfile.create({
      data: { ...platformTierProfileData(input), sources: { create: sourceRows(input.sources) }, ranges: { create: rangeRows(input) } },
      include: TIER_PROFILE_INCLUDE,
    })));
  }

  async deleteUnlessUsed(id: string): Promise<ProfileDeletion> {
    return deleteUnlessUsed(() => this.prisma.platformTierProfile.delete({ where: { id }, select: { id: true } }));
  }
}

export class PrismaPlatformPricingProfileRepository implements PlatformPricingProfileRepository {
  constructor(private readonly prisma: ClientFor<'profiles'>) {}

  async findAll(): Promise<PlatformPricingProfile[]> {
    return (await this.prisma.platformPricingProfile.findMany({ orderBy: { name: 'asc' }, include: PRICING_PROFILE_INCLUDE })).map(toPlatformPricingProfile);
  }

  async findById(id: string): Promise<PlatformPricingProfile | null> {
    const row = await this.prisma.platformPricingProfile.findUnique({ where: { id }, include: PRICING_PROFILE_INCLUDE });
    return row ? toPlatformPricingProfile(row) : null;
  }

  async exists(id: string): Promise<boolean> {
    return (await this.prisma.platformPricingProfile.findUnique({ where: { id }, select: { id: true } })) !== null;
  }

  async findBySportLeague(sportLeagueId: string): Promise<PlatformPricingProfile | null> {
    // The league names exactly one, so the filter finds one row or, for an unknown league, none.
    const row = await this.prisma.platformPricingProfile.findFirst({ where: { sportLeagues: { some: { id: sportLeagueId } } }, include: PRICING_PROFILE_INCLUDE });
    return row ? toPlatformPricingProfile(row) : null;
  }

  async create(input: PlatformPricingProfileWrite): Promise<PlatformPricingProfile | ProfileTaken> {
    return unlessTaken(async () => toPlatformPricingProfile(await this.prisma.platformPricingProfile.create({
      data: { ...platformPricingProfileData(input), sources: { create: sourceRows(input.sources) } },
      include: PRICING_PROFILE_INCLUDE,
    })));
  }

  async deleteUnlessUsed(id: string): Promise<ProfileDeletion> {
    return deleteUnlessUsed(() => this.prisma.platformPricingProfile.delete({ where: { id }, select: { id: true } }));
  }
}

/** The profile's own columns: the EQUAL_GROUPS ones set on EQUAL_GROUPS, null on RANGES (the database check). */
function platformTierProfileData(input: PlatformTierProfileWrite) {
  const equalGroups = input.type === TierProfileType.EQUAL_GROUPS
    ? { tierCount: input.tierCount, tierSize: input.tierSize, lastTier: input.lastTier, lastTierMax: input.lastTierMax }
    : { tierCount: null, tierSize: null, lastTier: null, lastTierMax: null };
  return { code: input.code, name: input.name, description: input.description, type: input.type, ...equalGroups };
}

/** A RANGES profile's ranges as rows; an EQUAL_GROUPS profile has none. */
function rangeRows(input: PlatformTierProfileWrite): Array<{ tierNumber: number; fromValue: number; toValue: number | null }> {
  return input.type === TierProfileType.RANGES
    ? input.ranges.map(({ tierNumber, fromValue, toValue }) => ({ tierNumber, fromValue, toValue }))
    : [];
}

function platformPricingProfileData(input: PlatformPricingProfileWrite) {
  return {
    code: input.code,
    name: input.name,
    description: input.description,
    salaryCap: input.salaryCap,
    unit: input.unit,
    topSharePercent: input.topSharePercent,
    floorSharePercent: input.floorSharePercent,
    steepness: input.steepness,
  };
}
