import { ContestStatus } from '@poolmaster/contract';
import type { ContestSummaryDto } from '@/lib/api';

/**
 * A league's current contests as a member's list shows them (#1763): in the order the API lists
 * them, Open first, then Live, each by start (#3140), without those still in Set up. The list never
 * re-sorts them.
 */
export function shownCurrentContests(contests: readonly ContestSummaryDto[]): ContestSummaryDto[] {
  return contests.filter((contest) => contest.status !== ContestStatus.DRAFT);
}
