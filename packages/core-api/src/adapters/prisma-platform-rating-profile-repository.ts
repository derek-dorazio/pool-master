/**
 * Prisma adapter for the rating profiles (#2028): `platform_rating_profiles`.
 */

import type { PlatformRatingProfileRepository } from '@poolmaster/shared/db';
import type { PlatformRatingProfile, RatingProfileNumbers } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';

const PROFILE_SELECT = { id: true, code: true, description: true, gamesCounted: true, lowestDropped: true, baselineFillPercent: true } as const;

export class PrismaPlatformRatingProfileRepository implements PlatformRatingProfileRepository {
  constructor(private readonly prisma: ClientFor<'profiles'>) {}

  async findAll(): Promise<PlatformRatingProfile[]> {
    return this.prisma.platformRatingProfile.findMany({ select: PROFILE_SELECT, orderBy: { code: 'asc' } });
  }

  async findNumbers(id: string): Promise<RatingProfileNumbers | null> {
    return this.prisma.platformRatingProfile.findUnique({ where: { id }, select: { gamesCounted: true, lowestDropped: true, baselineFillPercent: true } });
  }

  async exists(id: string): Promise<boolean> {
    return (await this.prisma.platformRatingProfile.count({ where: { id } })) > 0;
  }
}
