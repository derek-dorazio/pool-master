/**
 * Prisma adapter for ContestLeaderboardSnapshotRepository (#1435): each contest's leaderboard as
 * last computed, one row per contest and shown slot, overwritten in place. The (contest, slot)
 * key holds a null slot for the default board and is NULLS NOT DISTINCT (#2016), which Prisma's
 * unique lookups cannot name, so rows are found by filter.
 */

import type { Prisma, ContestLeaderboardSnapshot as SnapshotRow } from '@prisma/client';
import type {
  ContestLeaderboardSnapshot,
  ContestLeaderboardSnapshotKey,
  ContestLeaderboardSnapshotRepository,
  ContestLeaderboardSnapshotWrite,
} from '@poolmaster/shared/db';
import type { ContestReach } from '@poolmaster/shared/domain';
import { toJsonValue } from './prisma-json-value';
import { contestReachOf } from './prisma-contest-repository';
import type { RepositoryClient } from '../core/repository-client';

/**
 * A contest's covered slots on any of the events: the one filter an event's rebuild lists its
 * contests by, and the count of what that rebuild reaches (#3300).
 */
function coveredSlotsOnEventsWhere(sportEventIds: readonly string[]): Prisma.ContestSeasonSlotWhereInput {
  return { seasonSlot: { eventSlot: { sportEventId: { in: [...new Set(sportEventIds)] } } } };
}

export class PrismaContestLeaderboardSnapshotRepository<Board> implements ContestLeaderboardSnapshotRepository<Board> {
  constructor(private readonly prisma: RepositoryClient) {}

  async find({ contestId, contestSeasonSlotId }: ContestLeaderboardSnapshotKey): Promise<ContestLeaderboardSnapshot<Board> | null> {
    const row = await this.prisma.contestLeaderboardSnapshot.findFirst({ where: { contestId, contestSeasonSlotId } });
    return row ? toSnapshot<Board>(row) : null;
  }

  async findDefaultsByContests(contestIds: readonly string[]): Promise<ContestLeaderboardSnapshot<Board>[]> {
    if (contestIds.length === 0) return [];
    const rows = await this.prisma.contestLeaderboardSnapshot.findMany({
      where: { contestId: { in: [...new Set(contestIds)] }, contestSeasonSlotId: null },
    });
    return rows.map((row) => toSnapshot<Board>(row));
  }

  async findKeysByContestsOrEvents(contestIds: readonly string[], sportEventIds: readonly string[]): Promise<ContestLeaderboardSnapshotKey[]> {
    // The contests on the events first, by the event index: an OR across the two would read every snapshot.
    const named = [...new Set([...contestIds, ...await this.findContestIdsOnEvents(sportEventIds)])];
    if (named.length === 0) return [];
    return this.prisma.contestLeaderboardSnapshot.findMany({
      where: { contestId: { in: named } },
      select: { contestId: true, contestSeasonSlotId: true },
      orderBy: [{ contestId: 'asc' }, { contestSeasonSlotId: { sort: 'asc', nulls: 'first' } }],
    });
  }

  /** The contests covering a slot of any of the events, each once; none for no events. */
  private async findContestIdsOnEvents(sportEventIds: readonly string[]): Promise<string[]> {
    if (sportEventIds.length === 0) return [];
    const rows = await this.prisma.contestSeasonSlot.findMany({
      where: coveredSlotsOnEventsWhere(sportEventIds),
      select: { contestId: true },
      distinct: ['contestId'],
    });
    return rows.map((row) => row.contestId);
  }

  async countContestsWithBoardsOnEvent(sportEventId: string): Promise<ContestReach> {
    return contestReachOf(this.prisma, { seasonSlots: { some: coveredSlotsOnEventsWhere([sportEventId]) }, leaderboardSnapshots: { some: {} } });
  }

  async save(write: ContestLeaderboardSnapshotWrite<Board>): Promise<ContestLeaderboardSnapshot<Board> | null> {
    const stored = await this.overwriteOlder(write);
    if (stored) return stored;
    // No older row: there is none yet, or the one there is newer. Skipping a duplicate keeps the
    // newer one, and keeps two first rebuilds at once from failing each other.
    const { contestId, contestSeasonSlotId, boardFormat, computedFrom, contestUpdatedAt, validUntil } = write;
    const created = await this.prisma.contestLeaderboardSnapshot.createMany({
      data: [{ contestId, contestSeasonSlotId, boardFormat, computedFrom, contestUpdatedAt, validUntil, board: toJsonValue(write.board) }],
      skipDuplicates: true,
    });
    if (created.count > 0) return { ...write, version: 1 };
    // Another first build inserted between the two: overwrite it if it began earlier than this one,
    // or was written under an older board format.
    return this.overwriteOlder(write);
  }

  /**
   * Overwrites the stored row only if it was computed from older reads, or written under an older
   * board format (#1761), which is never served: one that began at the same moment or later holds
   * scores at least as new, and is kept. A row written under a newer format is never overwritten,
   * so a task still on older code during a deploy cannot replace it. One statement, answering the
   * row stored, or null when there is no older row.
   * Due: a write stamp: a board computed from older results never overwrites one computed from newer.
   */
  private async overwriteOlder(write: ContestLeaderboardSnapshotWrite<Board>): Promise<ContestLeaderboardSnapshot<Board> | null> {
    const { contestId, contestSeasonSlotId, boardFormat, computedFrom, contestUpdatedAt, validUntil } = write;
    // The (contest, slot) key holds at most one row, so this updates one or none.
    const updated = (await this.prisma.contestLeaderboardSnapshot.updateManyAndReturn({
      where: {
        contestId,
        contestSeasonSlotId,
        boardFormat: { lte: boardFormat },
        OR: [{ computedFrom: { lt: computedFrom } }, { boardFormat: { lt: boardFormat } }],
      },
      data: { boardFormat, computedFrom, contestUpdatedAt, validUntil, board: toJsonValue(write.board), version: { increment: 1 } },
    })).at(0);
    return updated ? toSnapshot<Board>(updated) : null;
  }

  async deleteAll(keys: readonly ContestLeaderboardSnapshotKey[]): Promise<void> {
    if (keys.length === 0) return;
    await this.prisma.contestLeaderboardSnapshot.deleteMany({
      where: { OR: keys.map(({ contestId, contestSeasonSlotId }) => ({ contestId, contestSeasonSlotId })) },
    });
  }
}

function toSnapshot<Board>(row: SnapshotRow): ContestLeaderboardSnapshot<Board> {
  return {
    contestId: row.contestId,
    contestSeasonSlotId: row.contestSeasonSlotId,
    version: row.version,
    boardFormat: row.boardFormat,
    computedFrom: row.computedFrom,
    contestUpdatedAt: row.contestUpdatedAt,
    validUntil: row.validUntil,
    // Written only by `save` of the same repository, from a `Board`.
    board: row.board as Board,
  };
}
