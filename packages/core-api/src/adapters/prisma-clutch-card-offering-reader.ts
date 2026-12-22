/**
 * Which sport leagues offer the Clutch Card (#2030): reads each league's scoring, rating and player
 * tier profiles and its synced provider's player stats flag, and judges them by `offersClutchCard`,
 * the one rule.
 */
import type { ClutchCardOfferingReader, StatsReadingLeague, UnfinishedPlayerPickContests } from '@poolmaster/shared/db';
import { CLUTCH_CARD_STATS_SYNC, PLAYER_PICK_CONTEST_TYPES, STRANDED_CLUTCH_CARDS_NAMED, UNFINISHED_CONTEST_STATUSES, offersClutchCard } from '@poolmaster/shared/domain';
import type { RepositoryClient } from '../core/repository-client';
import { kindMappingOf, kindSyncSelect } from './prisma-sync-provider';
import type { RowLocks } from './row-locks';

export class PrismaClutchCardOfferingReader implements ClutchCardOfferingReader {
  constructor(
    private readonly prisma: RepositoryClient,
    private readonly locks: Pick<RowLocks, 'sportLeagueForProfileEdit' | 'sportLeagueForClutchCardCreate' | 'sportLeaguesForProfileEdit' | 'providerForStatsEdit' | 'providerOfLeagueForStatsRead'>,
  ) {}

  async holdOfferedScoringProfileId(sportLeagueId: string): Promise<string | null> {
    await this.locks.sportLeagueForClutchCardCreate(sportLeagueId);
    return (await this.offeredScoringProfileIds([sportLeagueId])).get(sportLeagueId) ?? null;
  }

  async holdUnfinishedPlayerPickContests(sportLeagueId: string): Promise<UnfinishedPlayerPickContests> {
    await this.locks.sportLeagueForProfileEdit(sportLeagueId);
    return this.findUnfinishedPlayerPickContests([sportLeagueId]);
  }

  async findUnfinishedPlayerPickContests(sportLeagueIds: readonly string[]): Promise<UnfinishedPlayerPickContests> {
    if (sportLeagueIds.length === 0) return { contests: [], total: 0 };
    const where = {
      status: { in: [...UNFINISHED_CONTEST_STATUSES] },
      contestType: { in: [...PLAYER_PICK_CONTEST_TYPES] },
      sportLeagueSeason: { sportLeagueId: { in: [...sportLeagueIds] } },
    };
    const [contests, total] = await Promise.all([
      this.prisma.contest.findMany({
        where,
        select: { id: true, name: true, sportLeagueSeason: { select: { sportLeague: { select: { id: true, name: true } } } } },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: STRANDED_CLUTCH_CARDS_NAMED,
      }),
      this.prisma.contest.count({ where }),
    ]);
    return { contests: contests.map(({ id, name, sportLeagueSeason: { sportLeague } }) => ({ id, name, sportLeagueId: sportLeague.id, sportLeagueName: sportLeague.name })), total };
  }

  holdStatsProviderOf(providerLeagueId: string): Promise<void> {
    return this.locks.providerOfLeagueForStatsRead(providerLeagueId);
  }

  async holdLeaguesReadingStatsFrom(providerId: string): Promise<StatsReadingLeague[]> {
    await this.locks.providerForStatsEdit(providerId);
    const reading = await this.prisma.sportLeagueSyncProvider.findMany({
      where: { syncKind: CLUTCH_CARD_STATS_SYNC, sportLeagueProviderMapping: { providerLeague: { providerId } } },
      select: { sportLeagueId: true },
    });
    const ids = reading.map((row) => row.sportLeagueId);
    if (ids.length === 0) return [];
    await this.locks.sportLeaguesForProfileEdit(ids);
    const [leagues, counts] = await Promise.all([
      this.prisma.sportLeague.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          name: true,
          platformScoringProfileId: true,
          platformRatingProfileId: true,
          playerPlatformTierProfileId: true,
          syncProviders: kindSyncSelect(CLUTCH_CARD_STATS_SYNC, { providerLeague: { select: { provider: { select: { hasPlayerStats: true } } } } }),
        },
        orderBy: { id: 'asc' },
      }),
      this.prisma.sportLeagueSeason.findMany({
        where: { sportLeagueId: { in: ids } },
        select: {
          sportLeagueId: true,
          _count: { select: { contests: { where: { status: { in: [...UNFINISHED_CONTEST_STATUSES] }, contestType: { in: [...PLAYER_PICK_CONTEST_TYPES] } } } } },
        },
      }),
    ]);
    const unfinishedCountOf = (sportLeagueId: string) => counts
      .filter((season) => season.sportLeagueId === sportLeagueId)
      .reduce((sum, season) => sum + season._count.contests, 0);
    return leagues.map(({ syncProviders, ...league }) => {
      const mapping = kindMappingOf(syncProviders);
      return {
        ...league,
        syncProviders: mapping === null ? [] : [{ syncKind: CLUTCH_CARD_STATS_SYNC, mapping: { providerHasPlayerStats: mapping.providerLeague.provider.hasPlayerStats } }],
        unfinishedCount: unfinishedCountOf(league.id),
      };
    });
  }

  async findOfferingLeagueIds(sportLeagueIds: readonly string[]): Promise<Set<string>> {
    return new Set((await this.offeredScoringProfileIds(sportLeagueIds)).keys());
  }

  /** Of those asked about, each league that offers it, with its scoring profile; one read. */
  private async offeredScoringProfileIds(sportLeagueIds: readonly string[]): Promise<Map<string, string>> {
    if (sportLeagueIds.length === 0) return new Map();
    const leagues = await this.prisma.sportLeague.findMany({
      where: { id: { in: [...new Set(sportLeagueIds)] } },
      select: {
        id: true,
        platformScoringProfileId: true,
        platformRatingProfileId: true,
        playerPlatformTierProfileId: true,
        syncProviders: kindSyncSelect(CLUTCH_CARD_STATS_SYNC, { providerLeague: { select: { provider: { select: { hasPlayerStats: true } } } } }),
      },
    });
    return new Map(leagues.flatMap((league) => (
      // An offering league names its scoring profile (`offersClutchCard`), so the check narrows it.
      offersClutchCard(league, kindMappingOf(league.syncProviders)?.providerLeague.provider ?? null) && league.platformScoringProfileId !== null
        ? [[league.id, league.platformScoringProfileId] as const]
        : []
    )));
  }
}
