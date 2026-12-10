/**
 * The Prisma twin of the one "locked" rule, `isLocked` in `@poolmaster/shared/domain` (#3078): a
 * Season slot or Game is locked once its stored `locksAt` has passed. Every database read that
 * asks whether entries or picks have closed filters through these two, and nothing else reads a
 * start, a kickoff or a feed status for it.
 */

/** A slot or Game whose stored lock has passed by `now`. One with no lock yet is not locked. */
export function lockedWhere(now: Date): { locksAt: { lte: Date } } {
  return { locksAt: { lte: now } };
}

/** A slot or Game not locked at `now`: no lock yet, or one still ahead. */
export function notLockedWhere(now: Date): { OR: [{ locksAt: null }, { locksAt: { gt: Date } }] } {
  return { OR: [{ locksAt: null }, { locksAt: { gt: now } }] };
}
