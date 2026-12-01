/**
 * Prisma adapter for the scoring profile list (#2027): `platform_scoring_profiles` with their
 * weights, and how many sport leagues name each.
 */

import type { PrismaClient } from '@prisma/client';
import type { PlatformScoringProfileRepository, PlatformScoringProfileSummary } from '@poolmaster/shared/db';

export class PrismaPlatformScoringProfileRepository implements PlatformScoringProfileRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findAll(): Promise<PlatformScoringProfileSummary[]> {
    const [profiles, counts] = await Promise.all([
      this.prisma.platformScoringProfile.findMany({
        select: {
          id: true,
          code: true,
          description: true,
          weights: { select: { stat: true, points: true, perUnits: true }, orderBy: { orderIndex: 'asc' } },
        },
        orderBy: { code: 'asc' },
      }),
      this.prisma.sportLeague.groupBy({ by: ['platformScoringProfileId'], where: { platformScoringProfileId: { not: null } }, _count: { _all: true } }),
    ]);
    const countById = new Map(counts.map((group) => [group.platformScoringProfileId, group._count._all]));
    return profiles.map((profile) => ({
      id: profile.id,
      code: profile.code,
      description: profile.description,
      weights: profile.weights.map((weight) => ({ stat: weight.stat, points: weight.points, perUnits: weight.perUnits })),
      sportLeagueCount: countById.get(profile.id) ?? 0,
    }));
  }

  async exists(id: string): Promise<boolean> {
    return (await this.prisma.platformScoringProfile.count({ where: { id } })) > 0;
  }
}
