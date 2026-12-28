import { ContestStatusOrderForHomeCurrent, compareByEnumOrder, type Contest } from '@poolmaster/shared/domain';

const byHomeStatus = compareByEnumOrder(ContestStatusOrderForHomeCurrent);

/**
 * A league's current contests in the order every screen lists them (#1763, #3140): Open first,
 * then Live, then Set up (`ContestStatusOrderForHomeCurrent`), each by its lock, soonest first,
 * and a contest with no lock yet last in its group. `times` is `findContestTimes`' answer.
 * The list is the one order: a client filters it, never re-sorts it.
 */
export function inCurrentContestOrder<C extends Pick<Contest, 'id' | 'status'>>(contests: readonly C[], times: ReadonlyMap<string, { locksAt: Date | null }>): C[] {
  const bySoonestLock = (left: C, right: C): number => {
    const leftStart = times.get(left.id)?.locksAt ?? null;
    const rightStart = times.get(right.id)?.locksAt ?? null;
    if (leftStart === null || rightStart === null) {
      return (leftStart === null ? 1 : 0) - (rightStart === null ? 1 : 0);
    }
    return leftStart.getTime() - rightStart.getTime();
  };
  return [...contests].sort((left, right) => byHomeStatus(left.status, right.status) || bySoonestLock(left, right));
}
