import { ContestEntryStatus } from '@poolmaster/contract';
import { statusMoveTo, type AnyStatusMove, type StatusMove, type StatusMoves } from './status-moves';

/**
 * The declared moves of an entry's status for one slot (#3160), on `ContestEntrySlot`. A member's
 * submit, a random draw and a squares draw submit a draft; an edit after submit makes it a draft
 * again.
 */
export const CONTEST_ENTRY_STATUS_MOVES = {
  [ContestEntryStatus.DRAFT]: [ContestEntryStatus.SUBMITTED],
  [ContestEntryStatus.SUBMITTED]: [ContestEntryStatus.DRAFT],
} as const satisfies StatusMoves<ContestEntryStatus>;

/** The status an entry's row for a slot is created in. */
export const CONTEST_ENTRY_INITIAL_STATUS = ContestEntryStatus.DRAFT;

/** A declared move of an entry's status for a slot: into `To`, or any declared move. */
export type ContestEntryStatusMove<To extends ContestEntryStatus = ContestEntryStatus> = To extends ContestEntryStatus
  ? ([To] extends [AnyStatusMove<typeof CONTEST_ENTRY_STATUS_MOVES>['to']] ? StatusMove<typeof CONTEST_ENTRY_STATUS_MOVES, To> : never)
  : never;

/** The declared move of an entry's status into `to`. */
export function contestEntryStatusMoveTo<To extends ContestEntryStatus>(to: To): ContestEntryStatusMove<To> {
  return statusMoveTo(CONTEST_ENTRY_STATUS_MOVES, to) as ContestEntryStatusMove<To>;
}
