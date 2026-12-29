/**
 * Prisma adapter for the lock profiles (#3077, #3080): `platform_lock_profiles`.
 */

import type { PlatformLockProfileRepository } from '@poolmaster/shared/db';
import type { PlatformLockProfile } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { memoizedReadMany, ReadMemoKey } from '../core/request-read-memo';

const PROFILE_SELECT = { id: true, code: true, description: true, leadMinutes: true, fallbackDaysBefore: true, fallbackMinuteOfDay: true } as const;

export class PrismaPlatformLockProfileRepository implements PlatformLockProfileRepository {
  constructor(private readonly prisma: ClientFor<'profiles'>) {}

  async findAll(): Promise<PlatformLockProfile[]> {
    return this.prisma.platformLockProfile.findMany({ select: PROFILE_SELECT, orderBy: { code: 'asc' } });
  }

  async findById(id: string): Promise<PlatformLockProfile | null> {
    return this.prisma.platformLockProfile.findUnique({ where: { id }, select: PROFILE_SELECT });
  }

  async findByIds(ids: readonly string[]): Promise<ReadonlyMap<string, PlatformLockProfile>> {
    if (ids.length === 0) return new Map();
    const rows = await memoizedReadMany(this.prisma, ReadMemoKey.platformLockProfile, ids, (missing) => this.prisma.platformLockProfile.findMany({ where: { id: { in: [...missing] } }, select: PROFILE_SELECT }));
    return new Map(rows.map((row) => [row.id, row] as const));
  }
}
