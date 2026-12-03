/**
 * Prisma adapters for the points and championship profile ports (#2035): a handful of platform
 * rows each, and a league's own custom points. Select-only (#2364): rows are made and deleted,
 * never changed.
 */

import { Prisma, type PrismaClient } from '@prisma/client';
import type { ChampionshipProfileRepository, PointsProfileRepository } from '@poolmaster/shared/db';
import type { ChampionshipProfile, PointsProfile, PointsProfilePlace } from '@poolmaster/shared/domain';

const POINTS_PROFILE_INCLUDE = {
  places: { orderBy: { place: 'asc' }, select: { place: true, points: true } },
} as const satisfies Prisma.PlatformPointsProfileInclude;

type PointsProfileRow = Prisma.PlatformPointsProfileGetPayload<{ include: typeof POINTS_PROFILE_INCLUDE }>;

/** Platform profiles first (by code), then a league's own. */
const POINTS_PROFILE_ORDER = [{ ownerLeagueId: { sort: 'desc', nulls: 'first' } }, { code: 'asc' }, { createdAt: 'asc' }] as const satisfies Prisma.PlatformPointsProfileOrderByWithRelationInput[];

function toPointsProfile(row: PointsProfileRow): PointsProfile {
  return {
    id: row.id,
    code: row.code,
    kind: row.kind,
    pointsAfterTable: row.pointsAfterTable,
    ownerLeagueId: row.ownerLeagueId,
    places: row.places,
  };
}

/** Whether a profile's places are exactly these, place for place. */
function samePlaces(left: readonly PointsProfilePlace[], right: readonly PointsProfilePlace[]): boolean {
  const byPlace = new Map(right.map((row) => [row.place, row.points]));
  return left.length === right.length && left.every((row) => byPlace.get(row.place) === row.points);
}

export class PrismaPointsProfileRepository implements PointsProfileRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findForLeague(leagueId: string): Promise<PointsProfile[]> {
    const rows = await this.prisma.platformPointsProfile.findMany({
      where: { OR: [{ ownerLeagueId: null }, { ownerLeagueId: leagueId, leagues: { some: { id: leagueId } } }] },
      orderBy: [...POINTS_PROFILE_ORDER],
      include: POINTS_PROFILE_INCLUDE,
    });
    return rows.map(toPointsProfile);
  }

  async findByIds(ids: readonly string[]): Promise<PointsProfile[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.platformPointsProfile.findMany({ where: { id: { in: [...new Set(ids)] } }, include: POINTS_PROFILE_INCLUDE });
    return rows.map(toPointsProfile);
  }

  async findOrCreateForLeague(leagueId: string, places: readonly PointsProfilePlace[]): Promise<PointsProfile> {
    const own = await this.prisma.platformPointsProfile.findMany({ where: { ownerLeagueId: leagueId }, include: POINTS_PROFILE_INCLUDE });
    const same = own.find((row) => samePlaces(row.places, places));
    if (same !== undefined) return toPointsProfile(same);
    return toPointsProfile(await this.prisma.platformPointsProfile.create({
      data: { kind: 'TABLE', pointsAfterTable: 0, ownerLeagueId: leagueId, places: { create: places.map(({ place, points }) => ({ place, points })) } },
      include: POINTS_PROFILE_INCLUDE,
    }));
  }

  async deleteUnlessUsed(id: string): Promise<number | null> {
    // Only a league's own is ever deleted; the foreign keys of a league, a crowned cup and a closed
    // year refuse a profile still named, which closes the window a count-first check would leave.
    try {
      await this.prisma.platformPointsProfile.delete({ where: { id, ownerLeagueId: { not: null } }, select: { id: true } });
      return 0;
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError)) throw error;
      if (error.code === 'P2025') return null;
      if (error.code !== 'P2003') throw error;
      const [leagues, cups, years] = await Promise.all([
        this.prisma.league.count({ where: { platformPointsProfileId: id } }),
        this.prisma.cup.count({ where: { crownedPointsProfileId: id } }),
        this.prisma.leagueChampionshipYear.count({ where: { platformPointsProfileId: id } }),
      ]);
      return leagues + cups + years;
    }
  }
}

export class PrismaChampionshipProfileRepository implements ChampionshipProfileRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findAll(): Promise<ChampionshipProfile[]> {
    return this.prisma.platformChampionshipProfile.findMany({ orderBy: { code: 'asc' }, select: { id: true, code: true, counting: true } });
  }

  async findByIds(ids: readonly string[]): Promise<ChampionshipProfile[]> {
    if (ids.length === 0) return [];
    return this.prisma.platformChampionshipProfile.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, code: true, counting: true } });
  }
}
