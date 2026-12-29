/**
 * Prisma adapter for the read-only ContestEntryPickRepository port. There is no insert here on
 * purpose: `ContestEntryPickService` is the single insert path (plans/117 §7.1). The picks as
 * stored, from their two tables; who each is of is joined by `RosterPicks` (#3995).
 */

import { RosterPickPool, type ContestEntryPickRepository, type SeasonTeamPick } from '@poolmaster/shared/db';
import type { ContestEntryPick } from '@poolmaster/shared/domain';
import { mapContestEntryPickRowToDomain, mapSeasonTeamPickRowToDomain } from '../mappers/contest-entry-picks.mapper';
import type { ClientFor } from '../composition/model-owners';

/** By when they were made, then id. */
const IN_PICK_ORDER = [{ pickedAt: 'asc' as const }, { id: 'asc' as const }];

export class PrismaContestEntryPickRepository implements ContestEntryPickRepository {
  constructor(private readonly prisma: ClientFor<'contests'>) {}

  async findFieldPicksInEvents(entryIds: readonly string[], sportEventIds: readonly string[]): Promise<ContestEntryPick[]> {
    if (entryIds.length === 0 || sportEventIds.length === 0) return [];
    const rows = await this.prisma.contestEntryPick.findMany({
      where: { entryId: { in: [...entryIds] }, sportEventParticipant: { sportEventId: { in: [...new Set(sportEventIds)] } } },
      orderBy: IN_PICK_ORDER,
    });
    return rows.map(mapContestEntryPickRowToDomain);
  }

  async findFieldPicks(entryIds: readonly string[]): Promise<ContestEntryPick[]> {
    if (entryIds.length === 0) return [];
    const rows = await this.prisma.contestEntryPick.findMany({ where: { entryId: { in: [...entryIds] } }, orderBy: IN_PICK_ORDER });
    return rows.map(mapContestEntryPickRowToDomain);
  }

  async findSeasonTeamPicks(entryIds: readonly string[]): Promise<SeasonTeamPick[]> {
    if (entryIds.length === 0) return [];
    const rows = await this.prisma.contestEntrySeasonTeamPick.findMany({ where: { entryId: { in: [...entryIds] } }, orderBy: IN_PICK_ORDER });
    return rows.map(mapSeasonTeamPickRowToDomain);
  }

  async countByEntriesInEvent(entryIds: readonly string[], sportEventId: string, pool: RosterPickPool): Promise<Map<string, number>> {
    if (entryIds.length === 0) return new Map();
    const ofEntries = { entryId: { in: [...entryIds] } };
    // The pool's one table: an entry holds picks of its contest's pool alone.
    const rows = pool === RosterPickPool.SEASON_TEAMS
      ? await this.prisma.contestEntrySeasonTeamPick.groupBy({ by: ['entryId'], where: { ...ofEntries, seasonTeam: { team: { sportEventParticipants: { some: { sportEventId } } } } }, _count: { id: true } })
      : await this.prisma.contestEntryPick.groupBy({ by: ['entryId'], where: { ...ofEntries, sportEventParticipant: { sportEventId } }, _count: { id: true } });
    return new Map(rows.map((row) => [row.entryId, row._count.id]));
  }
}
