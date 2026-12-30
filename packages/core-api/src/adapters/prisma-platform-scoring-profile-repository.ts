/**
 * Prisma adapter for the scoring profile list (#2027): `platform_scoring_profiles` with their
 * weights.
 */

import type { PlatformScoringProfile, PlatformScoringProfileRepository, ScoringProfileWeight, SportLeagueScoringProfile } from '@poolmaster/shared/db';
import type { ClientFor } from '../composition/model-owners';

/** A profile's weights, in its order. */
const WEIGHTS_IN_ORDER = { select: { stat: true, points: true, perUnits: true }, orderBy: { orderIndex: 'asc' } } as const;

export class PrismaPlatformScoringProfileRepository implements PlatformScoringProfileRepository {
  constructor(private readonly prisma: ClientFor<'profiles'>) {}

  async findAll(): Promise<PlatformScoringProfile[]> {
    return this.prisma.platformScoringProfile.findMany({
      select: { id: true, code: true, description: true, weights: WEIGHTS_IN_ORDER },
      orderBy: { code: 'asc' },
    });
  }

  async exists(id: string): Promise<boolean> {
    return (await this.prisma.platformScoringProfile.count({ where: { id } })) > 0;
  }

  async findBySportLeague(sportLeagueIds: readonly string[]): Promise<Map<string, SportLeagueScoringProfile>> {
    if (sportLeagueIds.length === 0) return new Map();
    const naming = { id: { in: [...new Set(sportLeagueIds)] } };
    const profiles = await this.prisma.platformScoringProfile.findMany({
      where: { sportLeagues: { some: naming } },
      // Of the leagues, only the ids asked about: what the answer is keyed by.
      select: { code: true, weights: WEIGHTS_IN_ORDER, sportLeagues: { where: naming, select: { id: true } } },
    });
    return new Map(profiles.flatMap(({ code, weights, sportLeagues }) => sportLeagues.map(({ id }) => [id, { code, weights }] as const)));
  }

  async findWeights(ids: readonly string[]): Promise<ReadonlyMap<string, readonly ScoringProfileWeight[]>> {
    if (ids.length === 0) return new Map();
    const profiles = await this.prisma.platformScoringProfile.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, weights: WEIGHTS_IN_ORDER } });
    return new Map(profiles.map(({ id, weights }) => [id, weights] as const));
  }
}
