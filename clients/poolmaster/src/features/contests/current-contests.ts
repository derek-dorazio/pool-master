import { ContestStatus } from '@poolmaster/contract';
import type { ContestSummaryDto } from '@/lib/api';

/**
 * A league's current contests as a list shows them (#1763): in the order the API lists them, Open
 * first, then Live, then Set up, each by start (#3140), with Set up left out where the screen does
 * not show it. The list never re-sorts them.
 */
export function shownCurrentContests(
  contests: readonly ContestSummaryDto[],
  { showDrafts }: { showDrafts: boolean },
): ContestSummaryDto[] {
  return contests.filter((contest) => showDrafts || contest.status !== ContestStatus.DRAFT);
}
