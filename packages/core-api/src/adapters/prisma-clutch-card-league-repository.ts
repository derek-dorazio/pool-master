/** Prisma adapter for ClutchCardLeagueRepository (#2030): the sport leagues as their Clutch Card offer asks about them. */

import type { ClutchCardLeagueRepository, ClutchCardLeagueRow } from '@poolmaster/shared/db';
import { CLUTCH_CARD_STATS_SYNC, CLUTCH_CARD_SYNCS } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import type { RowLocks } from './row-locks';

export class PrismaClutchCardLeagueRepository implements ClutchCardLeagueRepository {
  constructor(
    private readonly prisma: ClientFor<'sportCatalog'>,
    private readonly locks: Pick<RowLocks, 'sportLeagueForClutchCardCreate' | 'sportLeaguesForProfileEdit'>,
  ) {}

  async findLeagues(sportLeagueIds: readonly string[]): Promise<ClutchCardLeagueRow[]> {
    if (sportLeagueIds.length === 0) return [];
    const leagues = await this.prisma.sportLeague.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...new Set(sportLeagueIds)] } },
      select: {
        id: true,
        name: true,
        platformScoringProfileId: true,
        platformRatingProfileId: true,
        playerPlatformTierProfileId: true,
        syncProviders: {
          where: { syncKind: { in: [...CLUTCH_CARD_SYNCS] } },
          select: { syncKind: true, sportLeagueProviderMapping: { select: { providerLeagueId: true } } },
        },
      },
    });
    return leagues.map(({ syncProviders, ...league }) => ({
      ...league,
      syncs: syncProviders.map(({ syncKind, sportLeagueProviderMapping }) => ({ syncKind, providerLeagueId: sportLeagueProviderMapping.providerLeagueId })),
    }));
  }

  async findIdsReadingStatsFrom(providerId: string): Promise<string[]> {
    const rows = await this.prisma.sportLeagueSyncProvider.findMany({
      where: { syncKind: CLUTCH_CARD_STATS_SYNC, sportLeagueProviderMapping: { providerLeague: { providerId } } },
      select: { sportLeagueId: true },
    });
    return rows.map((row) => row.sportLeagueId);
  }

  async holdForContestCreate(sportLeagueId: string): Promise<void> {
    await this.locks.sportLeagueForClutchCardCreate(sportLeagueId);
  }

  async holdForProfileEdit(sportLeagueIds: readonly string[]): Promise<void> {
    await this.locks.sportLeaguesForProfileEdit(sportLeagueIds);
  }
}
