/**
 * Which sport leagues offer the Clutch Card (#2030): reads each league's profiles and its synced
 * provider's player stats flag, and judges them by `offersClutchCard`, the one rule.
 */
import type { ClutchCardOfferingReader } from '@poolmaster/shared/db';
import { offersClutchCard } from '@poolmaster/shared/domain';
import type { RepositoryClient } from '../core/repository-client';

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
        playerPlatformTierProfileId: true,
        selectedProviderMapping: { select: { providerLeague: { select: { provider: { select: { hasPlayerStats: true } } } } } },
      },
    });
    return new Map(leagues.flatMap((league) => (
      // An offering league names its scoring profile (`offersClutchCard`), so the check narrows it.
      offersClutchCard(league, league.selectedProviderMapping?.providerLeague.provider ?? null) && league.platformScoringProfileId !== null
        ? [[league.id, league.platformScoringProfileId] as const]
        : []
    )));
  }
}
