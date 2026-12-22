/**
 * Which sport leagues offer the Clutch Card (#2030): reads each league's scoring, rating and player
 * tier profiles and its synced provider's player stats flag, and judges them by `offersClutchCard`,
 * the one rule.
 */
import type { ClutchCardOfferingReader, UnfinishedPlayerPickContest } from '@poolmaster/shared/db';
import { CLUTCH_CARD_STATS_SYNC, PLAYER_PICK_CONTEST_TYPES, UNFINISHED_CONTEST_STATUSES, offersClutchCard } from '@poolmaster/shared/domain';
import type { RepositoryClient } from '../core/repository-client';
import { kindMappingOf, kindSyncSelect } from './prisma-sync-provider';
import type { RowLocks } from './row-locks';

export class PrismaClutchCardOfferingReader implements ClutchCardOfferingReader {
  constructor(
    private readonly prisma: RepositoryClient,
    private readonly locks: Pick<RowLocks, 'sportLeagueForProfileEdit' | 'sportLeagueForClutchCardCreate'>,
  ) {}

  async holdOfferedScoringProfileId(sportLeagueId: string): Promise<string | null> {
    await this.locks.sportLeagueForClutchCardCreate(sportLeagueId);
    return (await this.offeredScoringProfileIds([sportLeagueId])).get(sportLeagueId) ?? null;
  }

  async holdUnfinishedPlayerPickContests(sportLeagueId: string): Promise<UnfinishedPlayerPickContest[]> {
    await this.locks.sportLeagueForProfileEdit(sportLeagueId);
    return this.prisma.contest.findMany({
      where: {
        status: { in: [...UNFINISHED_CONTEST_STATUSES] },
        contestType: { in: [...PLAYER_PICK_CONTEST_TYPES] },
        sportLeagueSeason: { sportLeagueId },
      },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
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
