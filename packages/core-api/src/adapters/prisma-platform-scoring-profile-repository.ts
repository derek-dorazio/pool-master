/**
 * Prisma adapter for the scoring profile list (#2027): `platform_scoring_profiles` with their
 * weights, and how many sport leagues name each.
 */

import type { PlatformScoringProfileRepository, PlatformScoringProfileSummary, SportLeagueScoringProfile } from '@poolmaster/shared/db';
import type { RepositoryClient } from '../core/repository-client';

export class PrismaPlatformScoringProfileRepository implements PlatformScoringProfileRepository {
  constructor(private readonly prisma: RepositoryClient) {}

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

  async findBySportLeague(sportLeagueIds: readonly string[]): Promise<Map<string, SportLeagueScoringProfile>> {
    if (sportLeagueIds.length === 0) return new Map();
    const leagues = await this.prisma.sportLeague.findMany({
      where: { id: { in: [...new Set(sportLeagueIds)] }, platformScoringProfileId: { not: null } },
      select: {
        id: true,
        platformScoringProfile: {
          select: { code: true, weights: { select: { stat: true, points: true, perUnits: true }, orderBy: { orderIndex: 'asc' } } },
        },
      },
    });
    return new Map(leagues.flatMap((league) => league.platformScoringProfile === null ? [] : [[league.id, {
      code: league.platformScoringProfile.code,
      weights: league.platformScoringProfile.weights.map((weight) => ({ stat: weight.stat, points: weight.points, perUnits: weight.perUnits })),
    }] as const]));
  }
}
