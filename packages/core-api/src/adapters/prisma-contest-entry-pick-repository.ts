/**
 * Prisma adapter for the read-only ContestEntryPickRepository port. There is no insert here on
 * purpose: `ContestEntryPickService` is the single insert path (plans/117 §7.1).
 */

import type {
  ContestEntryEventPick,
  ContestEntryPickRepository,
  ContestEntryPickWithParticipant,
} from '@poolmaster/shared/db';
import { mapContestEntryPickRowToDomain } from '../mappers/contest-entry-picks.mapper';
import type { RepositoryClient } from '../core/repository-client';

// A draw's picks in deal order; a member's (no sequence, #2630) by when they were made.
const PICK_ORDER = [{ pickSequence: { sort: 'asc' as const, nulls: 'last' as const } }, { pickedAt: 'asc' as const }, { id: 'asc' as const }];

export class PrismaContestEntryPickRepository implements ContestEntryPickRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findByEntriesAndEvents(entryIds: readonly string[], sportEventIds: readonly string[]): Promise<ContestEntryEventPick[]> {
    if (entryIds.length === 0 || sportEventIds.length === 0) return [];
    const rows = await this.prisma.contestEntryPick.findMany({
      where: { entryId: { in: [...entryIds] }, sportEventParticipant: { sportEventId: { in: [...sportEventIds] } } },
      include: { sportEventParticipant: { select: { sportEventId: true } } },
      orderBy: PICK_ORDER,
    });
    return rows.map((row) => ({ ...mapContestEntryPickRowToDomain(row), sportEventId: row.sportEventParticipant.sportEventId }));
  }

  async findByEntriesWithParticipant(
    entryIds: readonly string[],
    options?: { sportEventId?: string },
  ): Promise<ContestEntryPickWithParticipant[]> {
    if (entryIds.length === 0) return [];
    const rows = await this.prisma.contestEntryPick.findMany({
      where: {
        entryId: { in: [...entryIds] },
        ...(options?.sportEventId !== undefined && { sportEventParticipant: { sportEventId: options.sportEventId } }),
      },
      include: {
        sportEventParticipant: {
          select: {
            sportEventId: true,
            participantId: true,
            status: true,
            participant: { select: { name: true } },
          },
        },
      },
      orderBy: PICK_ORDER,
    });
    return rows.map((row) => ({
      ...mapContestEntryPickRowToDomain(row),
      sportEventId: row.sportEventParticipant.sportEventId,
      participant: {
        participantId: row.sportEventParticipant.participantId,
        participantName: row.sportEventParticipant.participant.name,
        status: row.sportEventParticipant.status,
      },
    }));
  }

  async countByEntries(entryIds: readonly string[]): Promise<Map<string, number>> {
    if (entryIds.length === 0) return new Map();
    const rows = await this.prisma.contestEntryPick.groupBy({
      by: ['entryId'],
      where: { entryId: { in: [...entryIds] } },
      _count: { id: true },
    });
    return new Map(rows.map((row) => [row.entryId, row._count.id]));
  }
}
