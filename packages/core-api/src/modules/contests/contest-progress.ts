import { ContestStatus, ContestType, isPredictionContestType, MatchStatus, SeasonSlotStatus, SlotKind } from '@poolmaster/shared/domain';
import type { Contest, ContestCoveredSlot, SportEventRoundMatch, SportEventRoundSlot } from '@poolmaster/shared/domain';

/** What a live contest's progress counts: its one slot's games, or its covered slots as weeks, rounds or events. */
export type ContestProgressUnit = 'GAMES' | 'WEEKS' | 'ROUNDS' | 'EVENTS';

/** How far a live contest has got (#1782): `played` of `total`, in `unit`. */
export type ContestProgress = { played: number; total: number; unit: ContestProgressUnit };

/**
 * What a covered slot counts as, read from its definition's kind (#2515): a WEEK is a week, a
 * TOURNAMENT an event of its own, and every knockout kind a round.
 */
const SLOT_PROGRESS_UNIT: Readonly<Record<SlotKind, ContestProgressUnit>> = {
  [SlotKind.WEEK]: 'WEEKS',
  [SlotKind.PLAY_IN]: 'ROUNDS',
  [SlotKind.ROUND_OF_64]: 'ROUNDS',
  [SlotKind.ROUND_OF_32]: 'ROUNDS',
  [SlotKind.ROUND_OF_16]: 'ROUNDS',
  [SlotKind.QUARTERFINAL]: 'ROUNDS',
  [SlotKind.SEMIFINAL]: 'ROUNDS',
  [SlotKind.THIRD_PLACE]: 'ROUNDS',
  [SlotKind.FINAL]: 'ROUNDS',
  [SlotKind.TOURNAMENT]: 'EVENTS',
};

type ProgressContest = Pick<Contest, 'contestType' | 'status'> & { coveredSlots: readonly Pick<ContestCoveredSlot, 'seasonSlotId' | 'slotKind' | 'status' | 'sportEventId'>[] };

/** The covered slots progress counts: every one but a cancelled slot, which counts for neither side. */
function countedSlots(contest: ProgressContest) {
  return contest.coveredSlots.filter((slot) => slot.status !== SeasonSlotStatus.CANCELLED);
}

/**
 * The one covered slot whose games a live contest's progress counts, or null: a prediction
 * contest of one slot (a week's pick'em) counts that slot's games. A squares contest is its one
 * Game, not its slot's games: its board covers a single Game, so counting the slot's other games
 * would show progress through games the board has no stake in, and one Game is never a count.
 */
export function slotCountedByGames(contest: ProgressContest): Pick<ContestCoveredSlot, 'seasonSlotId' | 'sportEventId'> | null {
  if (contest.status !== ContestStatus.ACTIVE || contest.contestType === ContestType.SQUARES || !isPredictionContestType(contest.contestType)) return null;
  const counted = countedSlots(contest);
  if (counted.length !== 1) return null;
  const [only] = counted;
  return only;
}

/**
 * A live contest's progress (#1782, #2515), the one place it is worked out, over its covered
 * slots. A contest of several slots counts them, in the unit their kind gives: weeks of a pick'em
 * season, rounds of a playoff, events of a golf season. A prediction contest of one slot counts that
 * slot's games. Cancelled slots and games count for neither side. Null when the contest is not
 * ACTIVE, when every covered slot is cancelled, when its slots count in different units, when it
 * is one slot of a roster or squares contest (its board says more), or when its one slot has fewer
 * than two games to count.
 * `games` are the event games the caller read for `slotCountedByGames`; only that slot's are counted.
 */
export function describeContestProgress(contest: ProgressContest, games: readonly (Pick<SportEventRoundMatch, 'status'> & { slot: Pick<SportEventRoundSlot, 'seasonSlotId'> })[]): ContestProgress | null {
  if (contest.status !== ContestStatus.ACTIVE) return null;
  const counted = countedSlots(contest);
  if (counted.length > 1) {
    // One competition's slots share a unit; slots that do not have no one word to count them in.
    const units = new Set(counted.map((slot) => SLOT_PROGRESS_UNIT[slot.slotKind]));
    if (units.size !== 1) return null;
    const [unit] = units;
    return { played: counted.filter((slot) => slot.status === SeasonSlotStatus.COMPLETED).length, total: counted.length, unit };
  }
  const slot = slotCountedByGames(contest);
  if (!slot) return null;
  const slotGames = games.filter((game) => game.slot.seasonSlotId === slot.seasonSlotId && game.status !== MatchStatus.CANCELLED);
  if (slotGames.length < 2) return null;
  return { played: slotGames.filter((game) => game.status === MatchStatus.COMPLETED).length, total: slotGames.length, unit: 'GAMES' };
}
