/**
 * Which cups a contest counts in (#2036): the one rule every cup and championship reader calls.
 * A contest counts in a cup when its template counts in cups, its contest type is one the cup's
 * definition lists, and the definition's coverage holds every slot it covers.
 */
import { CupContestCount, CupCoverage, CupName, type ContestType } from '@poolmaster/contract';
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

/** One contest's results as a crowning works them into its cup: the entries ranked, and each squad's finish and points. */
export interface CupContestResult {
  contestId: string;
  rankedEntryCount: number;
  finishes: ReadonlyArray<{ squadId: string; place: number; tiedCount: number; points: number }>;
}

/**
 * The contests, by id, that make crowning a crowned cup again now (`now`) save a different record
 * from the one its crowning saved (`saved`) (#4542): a correction moved a result, or the cup would
 * count a contest more or fewer. A cup's standings are worked out from these results alone, so none
 * means the same standings. What the crowning copied only to show (names, times) is no part of it.
 */
export function contestsCrowningDifferently(saved: readonly CupContestResult[], now: readonly CupContestResult[]): string[] {
  const savedKeys = resultKeys(saved);
  const nowKeys = resultKeys(now);
  return [...new Set([...savedKeys.keys(), ...nowKeys.keys()])].filter((contestId) => savedKeys.get(contestId) !== nowKeys.get(contestId));
}

/** Each contest's results as one value to compare, its finishes in no order of their own. */
function resultKeys(contests: readonly CupContestResult[]): Map<string, string> {
  return new Map(contests.map(({ contestId, rankedEntryCount, finishes }) => [
    contestId,
    JSON.stringify([rankedEntryCount, finishes.map(({ squadId, place, tiedCount, points }) => JSON.stringify([squadId, place, tiedCount, points])).sort()]),
  ]));
}

/** How many days after its crowning League Home and the Trophy case say who won a cup (#2036). */
const CUP_CROWNED_BANNER_DAYS = 7;

/** Whether a cup was crowned within `CUP_CROWNED_BANNER_DAYS` of `now`: the "{team} won the cup" banner shows. */
export function isCupRecentlyCrowned(crownedAt: Date | null, now: Date): boolean {
  return crownedAt !== null && now.getTime() - crownedAt.getTime() < CUP_CROWNED_BANNER_DAYS * DAY_MS;
}

/** Whether the squad placed in the cup: every active squad has a row, with nothing counted until it places. */
export function isPlacedInCup(standing: { contestsCounted: number }): boolean {
  return standing.contestsCounted > 0;
}

/**
 * The contest a cup will count next, of those it lists by first event start (#4392): the first one
 * live, else the first one still open; null when none is waiting.
 */
export function nextContestToCount<T extends { count: CupContestCount }>(contests: readonly T[]): T | null {
  return contests.find((contest) => contest.count === CupContestCount.LIVE)
    ?? contests.find((contest) => contest.count === CupContestCount.OPEN)
    ?? null;
}

/**
 * The ids of the cups that each sport league's name alone opens, of a season's cups in the order
 * they are listed (#4392): the sport league's Season Cup, else its first.
 */
export function sportLeagueDefaultCupIds(cups: ReadonlyArray<{ id: string; sportLeagueId: string; nameKind: CupName }>): ReadonlySet<string> {
  const chosen = new Map<string, { id: string; nameKind: CupName }>();
  for (const cup of cups) {
    const current = chosen.get(cup.sportLeagueId);
    if (current === undefined || (cup.nameKind === CupName.SEASON && current.nameKind !== CupName.SEASON)) chosen.set(cup.sportLeagueId, cup);
  }
  return new Set([...chosen.values()].map((cup) => cup.id));
}
