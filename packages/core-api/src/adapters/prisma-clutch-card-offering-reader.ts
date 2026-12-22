/**
 * Which sport leagues offer the Clutch Card (#2030): reads each league's scoring, rating and player
 * tier profiles and its synced provider's player stats flag, and judges them by `offersClutchCard`,
 * the one rule.
 */
import type { ClutchCardOfferingReader } from '@poolmaster/shared/db';
import { ProviderSyncKind, offersClutchCard } from '@poolmaster/shared/domain';
import type { RepositoryClient } from '../core/repository-client';
import { kindMappingOf, kindSyncSelect } from './prisma-sync-provider';

export class PrismaClutchCardOfferingReader implements ClutchCardOfferingReader {
  constructor(private readonly prisma: RepositoryClient) {}

  async findOfferingLeagueIds(sportLeagueIds: readonly string[]): Promise<Set<string>> {
    return new Set((await this.findOfferedScoringProfileIds(sportLeagueIds)).keys());
  }

  async findOfferedScoringProfileIds(sportLeagueIds: readonly string[]): Promise<Map<string, string>> {
    if (sportLeagueIds.length === 0) return new Map();
    const leagues = await this.prisma.sportLeague.findMany({
      where: { id: { in: [...new Set(sportLeagueIds)] } },
      select: {
        id: true,
        platformScoringProfileId: true,
        platformRatingProfileId: true,
        playerPlatformTierProfileId: true,
        syncProviders: kindSyncSelect(ProviderSyncKind.BOX_SCORES, { providerLeague: { select: { provider: { select: { hasPlayerStats: true } } } } }),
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
