/**
 * An in-memory ContestLeaderboardSnapshotRepository (#1435) that stores as the Prisma adapter does:
 * a write replaces only a snapshot that began computing earlier or was stored under an older board
 * format (#1761), never one stored under a newer format, and each one moves the version up.
 */
import type {
  ContestLeaderboardSnapshot,
  ContestLeaderboardSnapshotKey,
  ContestLeaderboardSnapshotRepository,
  ContestLeaderboardSnapshotWrite,
} from '@poolmaster/shared/db';
import type { ContestReach } from '@poolmaster/shared/domain';
import { LEADERBOARD_BOARD_FORMAT } from '../../packages/core-api/src/modules/contests/leaderboard-snapshots';

export class InMemoryLeaderboardSnapshots<Board> implements ContestLeaderboardSnapshotRepository<Board> {
  readonly rows = new Map<string, ContestLeaderboardSnapshot<Board>>();
  /** Each `save`, in order, whether it was stored or not. */
  readonly saves: ContestLeaderboardSnapshotWrite<Board>[] = [];

  /**
   * `contestsOnEvent` names the contests on each event and `leagueOf` each contest's league, which
   * this store does not know.
   */
  constructor(
    private readonly contestsOnEvent: (sportEventId: string) => readonly string[] = () => [],
    private readonly leagueOf: (contestId: string) => string = (contestId) => contestId,
  ) {}

  async find(key: ContestLeaderboardSnapshotKey): Promise<ContestLeaderboardSnapshot<Board> | null> {
    return this.rows.get(rowKey(key)) ?? null;
  }

  async findDefaultsByContests(contestIds: readonly string[]): Promise<ContestLeaderboardSnapshot<Board>[]> {
    return [...this.rows.values()].filter((row) => contestIds.includes(row.contestId) && row.contestSeasonSlotId === null);
  }

  async findKeysByContestsOrEvents(contestIds: readonly string[], sportEventIds: readonly string[]): Promise<ContestLeaderboardSnapshotKey[]> {
    const named = new Set([...contestIds, ...sportEventIds.flatMap((sportEventId) => this.contestsOnEvent(sportEventId))]);
    return [...this.rows.values()]
      .filter((row) => named.has(row.contestId))
      .map(({ contestId, contestSeasonSlotId }) => ({ contestId, contestSeasonSlotId }));
  }

  async countContestsWithBoardsOnEvent(sportEventId: string): Promise<ContestReach> {
    const boarded = new Set([...this.rows.values()].map((row) => row.contestId));
    const contests = [...new Set(this.contestsOnEvent(sportEventId))].filter((contestId) => boarded.has(contestId));
    return { contests: contests.length, leagues: new Set(contests.map(this.leagueOf)).size };
  }

  async save(write: ContestLeaderboardSnapshotWrite<Board>): Promise<ContestLeaderboardSnapshot<Board> | null> {
    this.saves.push(write);
    const key = rowKey(write);
    const stored = this.rows.get(key);
    if (stored && (stored.boardFormat > write.boardFormat || (stored.computedFrom >= write.computedFrom && stored.boardFormat === write.boardFormat))) return null;
    const saved = { ...write, version: (stored?.version ?? 0) + 1 };
    this.rows.set(key, saved);
    return saved;
  }

  async deleteAll(keys: readonly ContestLeaderboardSnapshotKey[]): Promise<void> {
    for (const key of keys) this.rows.delete(rowKey(key));
  }
}

/** The store's own key for a (contest, shown slot) row; the default board's slot is null. */
function rowKey({ contestId, contestSeasonSlotId }: ContestLeaderboardSnapshotKey): string {
  return `${contestId}:${contestSeasonSlotId ?? 'default'}`;
}

/** Any stored board: each kind's board lists its entries with their places. */
type PlacedBoard = { kind: string; board: { entries: readonly { entryId: string; position: number | null; displayPosition: string | null }[] } };

/**
 * Moves one entry to `position` on the contest's stored default board only (#1575), so a test can
 * tell a read answered from the stored board from one that computed the board again.
 */
export function placeOnStoredBoard<Board extends PlacedBoard>(
  snapshots: InMemoryLeaderboardSnapshots<Board>,
  contestId: string,
  entryId: string,
  position: number,
): void {
  const key = rowKey({ contestId, contestSeasonSlotId: null });
  const row = snapshots.rows.get(key);
  if (!row) throw new Error(`No stored default board for contest ${contestId}`);
  const entries = row.board.board.entries.map((entry) => (entry.entryId === entryId ? { ...entry, position, displayPosition: String(position) } : entry));
  snapshots.rows.set(key, { ...row, board: { ...row.board, board: { ...row.board.board, entries } } });
}

/**
 * Marks the contest's stored default board as written under the board format before the current
 * one (#1761), as a board stored before a deploy that changed the response shape is.
 */
export function storeUnderOlderBoardFormat<Board>(snapshots: InMemoryLeaderboardSnapshots<Board>, contestId: string): void {
  const key = rowKey({ contestId, contestSeasonSlotId: null });
  const row = snapshots.rows.get(key);
  if (!row) throw new Error(`No stored default board for contest ${contestId}`);
  snapshots.rows.set(key, { ...row, boardFormat: LEADERBOARD_BOARD_FORMAT - 1 });
}
