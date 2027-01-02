/**
 * A Season slot's results revision, and what it makes due (#4553). The slot carries the revision
 * its results must be settled at (`SportLeagueSeasonCompetitionSlot.resultsRevision`), raised by
 * one each time a result of it is corrected after a contest settled on it, or a root admin asks
 * for a Re-settle. Each contest keeps, per covered slot, the revision its settle last took the
 * slot in at (`ContestSeasonSlot.settledResultsRevision`). So one settle serves every cause: it
 * settles what is due, and a re-settle is a run of it.
 *
 * The settle reads the revisions before it reads any result and saves the ones it read. A
 * correction commits its raise with the corrected value, so one that lands while a settle runs
 * leaves the saved revision lower and the slot due again.
 */

import { SeasonSlotStatus, type ScoringFamily } from '@poolmaster/contract';
import { isSlotChangedAfterCompleted, isSlotStatusSettled, type SlotStatusFacts } from './slot-status';

/** One covered slot of a contest as its settle first reads it, before any result. */
export interface CoveredSlotRevision {
  /** The contest's own row for the slot (`ContestSeasonSlot`). */
  contestSeasonSlotId: string;
  seasonSlotId: string;
  /** The revision the slot's results must be settled at. */
  resultsRevision: number;
  /** The revision this contest's settle last took the slot in at; null until one has. */
  settledResultsRevision: number | null;
  /** Whether a root admin set the slot's status by hand, and so answers for its being complete. */
  statusSetByHand: boolean;
}

/**
 * Whether a slot at results revision `resultsRevision` is due on a contest that last took it in at
 * `settledResultsRevision`: never taken in, or taken in at a lower revision. The one comparison,
 * which the due read states in its `where` as well.
 */
export function isResultsRevisionDue(settledResultsRevision: number | null, resultsRevision: number): boolean {
  return settledResultsRevision === null || settledResultsRevision < resultsRevision;
}

/**
 * The covered slots of one contest that are due: each finished slot (COMPLETED or CANCELLED) the
 * contest never took in, or took in at a lower revision than the slot's own. A slot still being
 * played is never due. A slot that stays due because nothing may change it any more (its
 * championship year takes no change, or its games no longer complete it) is left due for good:
 * nothing sweeps for it, and the root admins' email from the job's close is the record.
 */
export function slotsDueOf<Slot extends { contestSeasonSlotId: string; status: SeasonSlotStatus }>(
  coveredSlots: readonly Slot[],
  revisions: readonly CoveredSlotRevision[],
): (Slot & CoveredSlotRevision)[] {
  const byId = new Map(revisions.map((revision) => [revision.contestSeasonSlotId, revision]));
  return coveredSlots.flatMap((slot) => {
    const revision = byId.get(slot.contestSeasonSlotId);
    if (revision === undefined || !isSlotStatusSettled(slot.status)) return [];
    return isResultsRevisionDue(revision.settledResultsRevision, revision.resultsRevision) ? [{ ...slot, ...revision }] : [];
  });
}

/**
 * Whether a slot's saved standings may be replaced from its results as they stand: its games
 * complete it, or a root admin set its status by hand and so answers for it. A first write asks
 * nothing of the games: the slot's COMPLETED status is enough, as it is for a slot completed by
 * hand whose games never complete it. A slot held here stays due; the write that completes its
 * games again is a correction of a settled slot, which raises its revision and queues its settle.
 */
export function maySavedStandingsBeReplaced(slot: Pick<CoveredSlotRevision, 'statusSetByHand'>, scoringFamily: ScoringFamily, play: Omit<SlotStatusFacts, 'current'> | null): boolean {
  if (slot.statusSetByHand || play === null) return true;
  return !isSlotChangedAfterCompleted(scoringFamily, { current: SeasonSlotStatus.COMPLETED, ...play });
}

/** An entry's saved result as a correction compares it: its place, its score and its pick counts. */
export interface SavedStandingFacts {
  /** What the row is of: the entry, and the covered slot for a slot standing. */
  key: string;
  position: number | null;
  displayPosition: string | null;
  totalScore: number | null;
  scoredPickCount: number;
  correctPickCount: number | null;
}

/** What a contest has saved, as a correction compares it before and after it settles again. */
export interface SavedResults {
  standings: readonly SavedStandingFacts[];
  /** What each covered slot's settle saved for every entry alike, by the contest's slot. */
  slots: readonly { contestSeasonSlotId: string; tiebreakerActual: number | null; countedGameCount: number | null }[];
}

/**
 * Whether settling again changed anything a contest had saved: a standing added, removed or
 * different in place, shown place, score or pick counts, or a slot's tiebreaker value or counted
 * games. What says a correction corrected something (`CONTEST_RESULTS_CORRECTED`): a settle that
 * writes the same values again tells nobody.
 */
export function savedResultsDiffer(before: SavedResults, after: SavedResults): boolean {
  const lines = (results: SavedResults) => [
    ...results.standings.map((row) => [row.key, row.position, row.displayPosition, row.totalScore, row.scoredPickCount, row.correctPickCount].join('|')),
    ...results.slots.map((slot) => ['slot', slot.contestSeasonSlotId, slot.tiebreakerActual, slot.countedGameCount].join('|')),
  ].sort();
  const left = lines(before);
  const right = lines(after);
  return left.length !== right.length || left.some((line, index) => line !== right[index]);
}
