/**
 * Which sport leagues offer the Clutch Card (#2030): reads each league's profiles and its synced
 * provider's player stats flag, and judges them by `offersClutchCard`, the one rule.
 */
import type { PrismaClient } from '@prisma/client';
import type { ClutchCardOfferingReader } from '@poolmaster/shared/db';
import { offersClutchCard } from '@poolmaster/shared/domain';

export class PrismaClutchCardOfferingReader implements ClutchCardOfferingReader {
  constructor(private readonly prisma: PrismaClient) {}

  async findOfferingLeagueIds(sportLeagueIds: readonly string[]): Promise<Set<string>> {
    if (sportLeagueIds.length === 0) return new Set();
    const leagues = await this.prisma.sportLeague.findMany({
      where: { id: { in: [...new Set(sportLeagueIds)] } },
      select: {
        id: true,
        platformScoringProfileId: true,
        playerPlatformTierProfileId: true,
        selectedProviderMapping: { select: { providerLeague: { select: { provider: { select: { hasPlayerStats: true } } } } } },
      },
    });
    return new Set(leagues
      .filter((league) => offersClutchCard(league, league.selectedProviderMapping?.providerLeague.provider ?? null))
      .map((league) => league.id));
  }
}
