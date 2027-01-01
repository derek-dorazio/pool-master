/**
 * The Prisma twin of the one "locked" rule, `isLocked` in `@poolmaster/shared/domain` (#3078): a
 * Season slot or Game is locked once its stored `locksAt` has passed. Every database read that
 * asks whether entries or picks have closed filters through these, and nothing else reads a start,
 * a kickoff or a feed status for it.
 */
import type { Prisma } from '@prisma/client';
import { SeasonSlotStatus, type LockTime } from '@poolmaster/shared/domain';

/** A row's stored lock (#3077): its time and source, set together (database check), or none. */
export function lockOf(row: { locksAt: Date | null; lockSource: LockTime['lockSource'] | null }): LockTime | null {
  return row.locksAt === null || row.lockSource === null ? null : { locksAt: row.locksAt, lockSource: row.lockSource };
}

/** A slot or Game whose stored lock has passed by `now`. One with no lock yet is not locked. */
function lockedWhere(now: Date): { locksAt: { lte: Date } } {
  return { locksAt: { lte: now } };
}

/** A slot or Game not locked at `now`: no lock yet, or one still ahead. */
export function notLockedWhere(now: Date): { OR: [{ locksAt: null }, { locksAt: { gt: Date } }] } {
  return { OR: [{ locksAt: null }, { locksAt: { gt: now } }] };
}

/**
 * A covered Season slot that has closed a contest's entries by `now`: not cancelled, its lock
 * passed. The Prisma twin of a contest's cutoff (`cutoffTiming`), which leaves a cancelled slot out.
 * A test slot locks the same way, from its own start (#3074).
 */
export function slotLockedWhere(now: Date): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return { status: { not: SeasonSlotStatus.CANCELLED }, ...lockedWhere(now) };
}

/**
 * A contest whose lock has passed by `now`, as `contestCutoff` works it out: one played on a single
 * chosen Game locks with that Game (#3078), any other once a slot it covers has locked. It reads
 * which of the two the contest has, never its type.
 */
export function contestLockedWhere(now: Date): { OR: [Prisma.ContestWhereInput, Prisma.ContestWhereInput] } {
  return { OR: [
    { squaresGame: { is: { game: lockedWhere(now) } } },
    { squaresGame: { is: null }, seasonSlots: { some: { seasonSlot: slotLockedWhere(now) } } },
  ] };
}

/** A covered Season slot, not cancelled, whose lock falls after `after` and by `by`: one closing a contest within that window. */
export function slotLockingWithinWhere(after: Date, by: Date): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return { status: { not: SeasonSlotStatus.CANCELLED }, locksAt: { gt: after, lte: by } };
}

/** Rows grouped by the lock each moves to (its time and source), with their ids: one write per group. */
export function sameLockGroups<Row extends LockTime>(rows: readonly Row[], idOf: (row: Row) => string): Array<{ ids: string[]; lock: LockTime }> {
  const groups = new Map<string, { ids: string[]; lock: LockTime }>();
  for (const row of rows) {
    const key = `${String(row.locksAt.getTime())}:${row.lockSource}`;
    const group = groups.get(key) ?? { ids: [], lock: { locksAt: row.locksAt, lockSource: row.lockSource } };
    group.ids.push(idOf(row));
    groups.set(key, group);
  }
  return [...groups.values()];
}
