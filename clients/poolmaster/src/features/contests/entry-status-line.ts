import { ContestEntryStatus } from '@poolmaster/contract';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';

/**
 * Where an entry stands, in the one line under its name on a pick screen (#1769): "Not submitted ·
 * submit by Thu 8:15 PM" or "Submitted · change until Thu 8:15 PM" while it can change, and its
 * status once it cannot. `closes` is when picks close, as the page words it.
 */
export function entryStatusLine({
  closes,
  isOpen,
  locks = displayString('page.contests.statusChangeUntil', { closes }),
  status,
}: {
  closes: string;
  /** How a submitted entry's picks lock, where they don't all lock at `closes`: "each pick locks at its kickoff". */
  locks?: string;
  /** The entry's own, and its picks can still change. */
  isOpen: boolean;
  status: ContestEntryStatus;
}): string {
  if (!isOpen) {
    return enumLabel('ContestEntryStatus', status);
  }
  return status === ContestEntryStatus.SUBMITTED ? displayString('page.contests.statusSubmittedLocks', { locks }) : displayString('page.contests.statusNotSubmitted', { closes });
}
