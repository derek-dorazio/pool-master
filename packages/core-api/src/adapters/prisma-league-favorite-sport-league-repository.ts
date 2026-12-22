/**
 * Prisma adapter for the LeagueFavoriteSportLeagueRepository port (#2709): a league's favorite
 * sport leagues, and the event email settings saved with them.
 */

import type { LeagueFavoriteSportLeagueRepository } from '@poolmaster/shared/db';
import type { EventEmailDelivery, Sport } from '@poolmaster/shared/domain';
import { forgettingReads, ReadMemoKey } from '../core/request-read-memo';
import type { RepositoryClient } from '../core/repository-client';
import { updateLeague } from './prisma-league-repository';

export class PrismaLeagueFavoriteSportLeagueRepository implements LeagueFavoriteSportLeagueRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  /** One read, with each favorite's sport league and sport for the order. */
  async findByLeague(leagueId: string): Promise<{ sportLeagueId: string; sport: Sport }[]> {
    const rows = await this.prisma.leagueFavoriteSportLeague.findMany({
      where: { leagueId },
      select: { sportLeagueId: true, sportLeague: { select: { sport: { select: { sport: true } } } } },
      orderBy: [{ sportLeague: { sport: { displayOrder: 'asc' } } }, { sportLeague: { name: 'asc' } }],
    });
    return rows.map((row) => ({ sportLeagueId: row.sportLeagueId, sport: row.sportLeague.sport.sport }));
  }

  async findByLeagues(leagueIds: readonly string[]): Promise<Map<string, Set<string>>> {
    const favorites = new Map<string, Set<string>>();
    if (leagueIds.length === 0) return favorites;
    const rows = await this.prisma.leagueFavoriteSportLeague.findMany({
      where: { leagueId: { in: [...new Set(leagueIds)] } },
      select: { leagueId: true, sportLeagueId: true },
    });
    for (const row of rows) {
      favorites.set(row.leagueId, (favorites.get(row.leagueId) ?? new Set()).add(row.sportLeagueId));
    }
    return favorites;
  }

  async saveEventEmailSettings(
    leagueId: string,
    settings: { favoriteSportLeagueIds: readonly string[]; eventEmailDelivery: EventEmailDelivery },
  ): Promise<void> {
    // The league row changes, so a league remembered for this request is read again (#1176).
    await forgettingReads(ReadMemoKey.league, () => this.prisma.$transaction([
      this.prisma.leagueFavoriteSportLeague.deleteMany({ where: { leagueId, sportLeagueId: { notIn: [...settings.favoriteSportLeagueIds] } } }),
      this.prisma.leagueFavoriteSportLeague.createMany({
        data: settings.favoriteSportLeagueIds.map((sportLeagueId) => ({ leagueId, sportLeagueId })),
        skipDuplicates: true,
      }),
      updateLeague(this.prisma, leagueId, { eventEmailDelivery: settings.eventEmailDelivery }),
    ]));
  }
}
