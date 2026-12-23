/**
 * Prisma adapter for the lock profiles (#3077, #3080): `platform_lock_profiles`, and how many sport
 * leagues name each.
 */

import type { PlatformLockProfileRepository, PlatformLockProfileSummary } from '@poolmaster/shared/db';
import type { PlatformLockProfile } from '@poolmaster/shared/domain';
import type { RepositoryClient } from '../core/repository-client';

const PROFILE_SELECT = { id: true, code: true, description: true, leadMinutes: true, fallbackDaysBefore: true, fallbackMinuteOfDay: true } as const;

export class PrismaPlatformLockProfileRepository implements PlatformLockProfileRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findAll(): Promise<PlatformLockProfileSummary[]> {
    const [profiles, counts] = await Promise.all([
      this.prisma.platformLockProfile.findMany({ select: PROFILE_SELECT, orderBy: { code: 'asc' } }),
      this.prisma.sportLeague.groupBy({ by: ['platformLockProfileId'], _count: { _all: true } }),
    ]);
    const countById = new Map(counts.map((group) => [group.platformLockProfileId, group._count._all]));
    return profiles.map((profile) => ({ ...profile, sportLeagueCount: countById.get(profile.id) ?? 0 }));
  }

  async findById(id: string): Promise<PlatformLockProfile | null> {
    return this.prisma.platformLockProfile.findUnique({ where: { id }, select: PROFILE_SELECT });
  }
}
