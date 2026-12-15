/**
 * Prisma adapter for the rating profiles (#2028): `platform_rating_profiles`, and how many sport
 * leagues name each.
 */

import type { PlatformRatingProfileRepository, PlatformRatingProfileSummary } from '@poolmaster/shared/db';
import type { RepositoryClient } from '../core/repository-client';

const PROFILE_SELECT = { id: true, code: true, description: true, gamesCounted: true, lowestDropped: true, baselineFillPercent: true } as const;

export class PrismaPlatformRatingProfileRepository implements PlatformRatingProfileRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findAll(): Promise<PlatformRatingProfileSummary[]> {
    const [profiles, counts] = await Promise.all([
      this.prisma.platformRatingProfile.findMany({ select: PROFILE_SELECT, orderBy: { code: 'asc' } }),
      this.prisma.sportLeague.groupBy({ by: ['platformRatingProfileId'], where: { platformRatingProfileId: { not: null } }, _count: { _all: true } }),
    ]);
    const countById = new Map(counts.map((group) => [group.platformRatingProfileId, group._count._all]));
    return profiles.map((profile) => ({ ...profile, sportLeagueCount: countById.get(profile.id) ?? 0 }));
  }

  async exists(id: string): Promise<boolean> {
    return (await this.prisma.platformRatingProfile.count({ where: { id } })) > 0;
  }
}
