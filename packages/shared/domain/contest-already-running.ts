/**
 * A league runs one contest per format and preset on the same slots (#3460, #3468, Derek 12-16).
 * Two contests are on the same slots when they cover exactly the same Season slots and, for a
 * contest built on one Game (squares), the same Game. On the same slots, a second contest of the
 * same contest type made from the same preset (its configuration's template) is refused; one of
 * the same contest type from another preset is allowed once the commissioner confirms it,
 * having been told which contests of the format already run there. A commissioner who wants a
 * true second runs it in another league. The one rule for "the league already runs this"
 * (#2693): Create contest and Change event check it under the league's row lock, an offering
 * names what it finds, and an event page's Start shows View once none is left to make (`isOfferingTaken`). A contest
 * covers exactly its slots, whatever event they sit in, so a whole-playoff contest is not one on
 * the Super Bowl, and pick'em's week 2 is not its week 1.
 */
import type { ContestType } from '@poolmaster/contract';
import type { Contest } from './types';

/**
 * What the one-contest-per-format rule (`contestsRunningOnSlots`) reads of a league's running
 * contest (#3986): its id, type, preset, covered Season slots and Game, and nothing else
 * (`ContestRepository.findRunningShapesByLeague`).
 */
export type RunningContestShape = Pick<Contest, 'id' | 'contestType' | 'coveredSeasonSlotIds' | 'squaresGame'> & {
  /** The preset it was made from: its configuration's template, written once. */
  templateId: string;
};

/** The contest a league would make, or an offering it could make: its type, preset, slots and Game. */
export interface ContestLikeTarget {
  contestType: ContestType;
  templateId: string;
  seasonSlotIds: readonly string[];
  /**
   * The Game a contest built on one Game is made on (squares). Absent for an offering, which
   * names no Game, and then a contest on any Game of the slots is one running there.
   */
  sportEventRoundMatchGameId?: string;
}

/** What a league runs on a target's slots of its format (`contestsRunningOnSlots`). */
export interface ContestsRunningOnSlots<C> {
  /** The contest of the same preset: a second is refused. Null when none is. */
  samePreset: C | null;
  /** The contests of the same format from other presets, oldest first: a second needs confirming. */
  otherPresets: C[];
}

/** Whether two lists hold the same slots, whatever their order. */
function sameSlots(left: readonly string[], right: readonly string[]): boolean {
  const slots = new Set(left);
  return slots.size === new Set(right).size && right.every((id) => slots.has(id));
}

/**
 * The contests of `contests` of the target's contest type on exactly its Season slots (on the
 * same Game when the target names one), split by whether they are its preset. The caller passes
 * the league's current contests, leaving out a contest that is the target itself.
 */
export function contestsRunningOnSlots<C extends Omit<RunningContestShape, 'id'>>(
  contests: readonly C[],
  target: ContestLikeTarget,
): ContestsRunningOnSlots<C> {
  const onSlots = contests.filter((contest) => contest.contestType === target.contestType
    && sameSlots(contest.coveredSeasonSlotIds, target.seasonSlotIds)
    && (target.sportEventRoundMatchGameId === undefined || contest.squaresGame?.sportEventRoundMatchGameId === target.sportEventRoundMatchGameId));
  return {
    samePreset: onSlots.find((contest) => contest.templateId === target.templateId) ?? null,
    otherPresets: onSlots.filter((contest) => contest.templateId !== target.templateId),
  };
}

/**
 * Whether the league's own contests leave nothing of an offering to set up (#4611): it runs one of
 * the preset on the offering's slots and, for a contest type played on one Game, on every Game of
 * them a contest can still be made on (`openGameIds`; null for any other type). Each Game is asked
 * as creating a contest on it asks (`contestsRunningOnSlots`), so while one is free it is not taken.
 * With no Game left to choose, the contest it runs is the answer.
 * Don't use for: which contest the league runs there (use `contestsRunningOnSlots`).
 */
export function isOfferingTaken(
  contests: readonly RunningContestShape[],
  offering: Omit<ContestLikeTarget, 'sportEventRoundMatchGameId'>,
  openGameIds: readonly string[] | null,
): boolean {
  const isRunOn = (sportEventRoundMatchGameId?: string) => contestsRunningOnSlots(contests, { ...offering, sportEventRoundMatchGameId }).samePreset !== null;
  return isRunOn() && (openGameIds === null || openGameIds.every((gameId) => isRunOn(gameId)));
}

/**
 * The contests of other presets running on the slots that the commissioner has not confirmed
 * (`confirmedContestIds`, the ids the warning named): while any is left, the contest is not made.
 */
export function unconfirmedOtherPresets<C extends { id: string }>(running: ContestsRunningOnSlots<C>, confirmedContestIds: readonly string[]): C[] {
  const confirmed = new Set(confirmedContestIds);
  return running.otherPresets.filter((contest) => !confirmed.has(contest.id));
}
