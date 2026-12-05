import { ContestEntryStatus } from '@poolmaster/shared/domain';
import { enumLabel, displayString } from '@poolmaster/shared/display-strings';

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
  /** Null while another team's entry is hidden. */
  status: ContestEntryStatus | null;
}): string {
  if (status === null) {
    return displayString('page.contests.statusHidden');
  }
  if (!isOpen) {
    return enumLabel('ContestEntryStatus', status);
  }
  return status === ContestEntryStatus.SUBMITTED ? displayString('page.contests.statusSubmittedLocks', { locks }) : displayString('page.contests.statusNotSubmitted', { closes });
}

/**
 * The Name and submit card's status beside its button (#1769): that the entry is submitted, else
 * what still blocks Submit, else when to submit by.
 */
export function entryFinishStatus({
  closes,
  hint,
  isSubmitted,
  locks = displayString('page.contests.statusChangeUntil', { closes }),
}: {
  closes: string;
  hint: string | null;
  isSubmitted: boolean;
  /** As on the status line: how a submitted entry's picks lock, where not all at `closes`. */
  locks?: string;
}): string {
  if (isSubmitted) {
    return displayString('page.contests.statusFinishSubmitted', { locks });
  }
  return hint ?? displayString('page.contests.statusSubmitBy', { closes });
}
