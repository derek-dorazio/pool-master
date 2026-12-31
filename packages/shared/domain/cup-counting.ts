/**
 * Which cups a contest counts in (#2036): the one rule every cup and championship reader calls.
 * A contest counts in a cup when its template counts in cups, its contest type is one the cup's
 * definition lists, and the definition's coverage holds every slot it covers.
 */
import { CupCoverage, type ContestType } from '@poolmaster/contract';
import type { CupDefinition } from './types';
import { DAY_MS } from './durations';

/** What a contest is, as the cup counting rule reads it. */
export interface CupCountingContest {
  contestType: ContestType;
  /** Its template's `countsInCups`: a ONE_SLOT ranked setup. */
  countsInCups: boolean;
  /** The slot definitions of the Season slots it covers. */
  slotDefinitionIds: readonly string[];
}

/** Whether `contest` counts in a cup of `definition`. */
export function contestCountsInCup(
  contest: CupCountingContest,
  definition: Pick<CupDefinition, 'coverage' | 'contestTypes' | 'slotDefinitionIds'>,
): boolean {
  if (!contest.countsInCups || !definition.contestTypes.includes(contest.contestType) || contest.slotDefinitionIds.length === 0) {
    return false;
  }
  if (definition.coverage === CupCoverage.ALL_SLOTS) {
    return true;
  }
  const listed = new Set(definition.slotDefinitionIds);
  return contest.slotDefinitionIds.every((id) => listed.has(id));
}

/**
 * How long after a cup's last covered slot ends its counted contests have to go final before the
 * cup raises CUP_WAITING_ON_CONTEST (#2036): a contest settles minutes after its last event, so
 * two days means something is stuck, not slow.
 */
export const CUP_CROWNING_GRACE_MS = 2 * DAY_MS;

/** How many days after its crowning League Home and the Trophy case say who won a cup (#2036). */
const CUP_CROWNED_BANNER_DAYS = 7;

/** Whether a cup was crowned within `CUP_CROWNED_BANNER_DAYS` of `now`: the "{team} won the cup" banner shows. */
export function isCupRecentlyCrowned(crownedAt: Date | null, now: Date): boolean {
  return crownedAt !== null && now.getTime() - crownedAt.getTime() < CUP_CROWNED_BANNER_DAYS * DAY_MS;
}
