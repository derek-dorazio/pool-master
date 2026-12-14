import { ContestStatusOrderForHomeCurrent, compareByEnumOrder, type Contest } from '@poolmaster/shared/domain';

const byHomeStatus = compareByEnumOrder(ContestStatusOrderForHomeCurrent);

/**
 * A league's current contests in the order every screen lists them (#1763, #3140): Open first,
 * then Live, then Set up (`ContestStatusOrderForHomeCurrent`), each by its start, soonest first,
 * and a contest with no start yet last in its group. `starts` is `findContestStarts`' answer.
 * The list is the one order: a client filters it, never re-sorts it.
 */
export function inCurrentContestOrder(contests: readonly Contest[], starts: ReadonlyMap<string, Date | null>): Contest[] {
  const bySoonestStart = (left: Contest, right: Contest): number => {
    const leftStart = starts.get(left.id) ?? null;
    const rightStart = starts.get(right.id) ?? null;
    if (leftStart === null || rightStart === null) {
      return (leftStart === null ? 1 : 0) - (rightStart === null ? 1 : 0);
    }
    return leftStart.getTime() - rightStart.getTime();
  };
  return [...contests].sort((left, right) => byHomeStatus(left.status, right.status) || bySoonestStart(left, right));
}
