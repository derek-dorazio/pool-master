/**
 * How far a Season's competitions and phases have got, and a competition's champion (#2158, 14c).
 * Status bubbles up one more level than the event (`slot-status.ts`): a Season competition from its
 * Season slots, a Season phase from its competitions. Pure, so the refresh jobs and their tests read
 * the same rule. A root admin's test slot is never one of the slots these read: the caller leaves
 * test slots out in its one query, so a test slot never holds a real competition open, closes it,
 * or names its champion.
 */

import { MatchSideOutcome, SeasonCompetitionStatus, type SeasonSlotStatus } from '@poolmaster/contract';
import { isSlotStatusSettled, hasSlotPlayBegun } from './slot-status';
import type { AnyStatusMove, StatusMove, StatusMoves } from './status-moves';

/**
 * The declared status moves of a Season competition and of a Season phase (#3160), which share the
 * status: each follows what is below it (`seasonCompetitionStatusOf`, `seasonPhaseStatusOf`) and
 * moves either way, as a slot reopened after its competition completed takes it back. So every
 * status moves to every other. `moveSeasonCompetitionStatus` and `moveSeasonPhaseStatus` in the
 * core-api adapters are the one writers.
 */
export const SEASON_COMPETITION_STATUS_MOVES = {
  [SeasonCompetitionStatus.SCHEDULED]: [SeasonCompetitionStatus.IN_PROGRESS, SeasonCompetitionStatus.COMPLETED],
  [SeasonCompetitionStatus.IN_PROGRESS]: [SeasonCompetitionStatus.SCHEDULED, SeasonCompetitionStatus.COMPLETED],
  [SeasonCompetitionStatus.COMPLETED]: [SeasonCompetitionStatus.SCHEDULED, SeasonCompetitionStatus.IN_PROGRESS],
} as const satisfies StatusMoves<SeasonCompetitionStatus>;

/** A declared move of a Season competition's or phase's status: into `To`, or any declared move. */
export type SeasonCompetitionStatusMove<To extends SeasonCompetitionStatus = SeasonCompetitionStatus> = To extends SeasonCompetitionStatus
  ? ([To] extends [AnyStatusMove<typeof SEASON_COMPETITION_STATUS_MOVES>['to']] ? StatusMove<typeof SEASON_COMPETITION_STATUS_MOVES, To> : never)
  : never;

/**
 * The status a Season competition's real Season slots give it: SCHEDULED while none has started
 * (or it has none), COMPLETED once every one is finished (COMPLETED or CANCELLED, the one rule 18.A
 * settles by), IN_PROGRESS between. A cancelled slot was never played, so it starts nothing, as an
 * event's slots do (`sportEventStatusStepsOfSlots`). Every slot cancelled is COMPLETED: there is nothing
 * left to play; whether it then has a champion is `seasonChampionOf`'s question. It moves either
 * way: a slot reopened after it completed takes its competition back to IN_PROGRESS.
 */
export function seasonCompetitionStatusOf(realSlotStatuses: readonly SeasonSlotStatus[]): SeasonCompetitionStatus {
  if (realSlotStatuses.length === 0) return SeasonCompetitionStatus.SCHEDULED;
  if (realSlotStatuses.every(isSlotStatusSettled)) return SeasonCompetitionStatus.COMPLETED;
  return realSlotStatuses.some(hasSlotPlayBegun)
    ? SeasonCompetitionStatus.IN_PROGRESS
    : SeasonCompetitionStatus.SCHEDULED;
}

/**
 * The status a Season phase's competitions give it, over only the competitions that have a real
 * Season slot: one with none (an empty preseason) has nothing to play and never holds its phase
 * open. SCHEDULED while every one is (or there is none), COMPLETED once every one is, IN_PROGRESS
 * between. It moves either way, as its competitions do.
 */
export function seasonPhaseStatusOf(playedCompetitionStatuses: readonly SeasonCompetitionStatus[]): SeasonCompetitionStatus {
  if (playedCompetitionStatuses.every((status) => status === SeasonCompetitionStatus.SCHEDULED)) return SeasonCompetitionStatus.SCHEDULED;
  if (playedCompetitionStatuses.every((status) => status === SeasonCompetitionStatus.COMPLETED)) return SeasonCompetitionStatus.COMPLETED;
  return SeasonCompetitionStatus.IN_PROGRESS;
}

/** One Match of a competition's FINAL Season slot, each side with its outcome and the participant its field row names. */
export interface FinalSlotMatch {
  sides: ReadonlyArray<{ outcome: MatchSideOutcome; participantId: string | null }>;
}

/** A competition's real FINAL Season slot, with the Matches played in it. */
export interface FinalSlot {
  seasonSlotId: string;
  matches: readonly FinalSlotMatch[];
}

/**
 * Who won a COMPLETED competition (#2158): the participant on the WON side of its FINAL slot's one
 * Match, as the feed's result states it. Never guessed from a score or a date.
 * - NONE: the competition has no real FINAL slot (a golf season, a pick'em league), so it has no champion.
 * - CHAMPION: exactly one FINAL slot, with exactly one Match, which has exactly one WON side.
 * - UNDETERMINED: a FINAL slot that names no single winner (cancelled, no result, more than one
 *   Match), or two FINAL slots, a data error. No champion is written; the finding names the slots.
 */
export type SeasonChampion =
  | { kind: 'NONE' }
  | { kind: 'CHAMPION'; participantId: string; seasonSlotId: string }
  | { kind: 'UNDETERMINED'; seasonSlotIds: readonly string[] };

export function seasonChampionOf(finalSlots: readonly FinalSlot[]): SeasonChampion {
  const [only, ...otherSlots] = finalSlots;
  if (only === undefined) return { kind: 'NONE' };
  const [match, ...otherMatches] = only.matches;
  if (otherSlots.length > 0 || match === undefined || otherMatches.length > 0) return { kind: 'UNDETERMINED', seasonSlotIds: finalSlots.map((slot) => slot.seasonSlotId) };
  const [winner, ...otherWinners] = match.sides.filter((side) => side.outcome === MatchSideOutcome.WON);
  const participantId = winner !== undefined && otherWinners.length === 0 ? winner.participantId : null;
  return participantId === null
    ? { kind: 'UNDETERMINED', seasonSlotIds: [only.seasonSlotId] }
    : { kind: 'CHAMPION', participantId, seasonSlotId: only.seasonSlotId };
}

/** Whether nothing of a Season's phase is left to play: every real slot of it is completed or cancelled, as its status says. */
export function isSeasonPhaseOver(status: SeasonCompetitionStatus): boolean {
  return status === SeasonCompetitionStatus.COMPLETED;
}
