import type {
  ContestEntryRoundMatchPredictionChange,
  ContestEntryRoundMatchPredictionSaveResult,
} from '@poolmaster/shared/db';
import type { GamePicks } from '../../packages/core-api/src/modules/contest-entry-picks/game-picks';

/**
 * Writes a change to an entry's picks for one event as given, whatever the week holds under the
 * entry's lock: a test's seed, or a test of the write itself. The service decides a change from
 * the locked week (#1268); a test that only needs the rows written does not.
 */
export function writePicks(
  gamePicks: Pick<GamePicks, 'save'>,
  { contestEntryId, sportEventId, contestSeasonSlotId, at, ...change }: { contestEntryId: string; sportEventId: string; contestSeasonSlotId: string; at: Date } & ContestEntryRoundMatchPredictionChange,
): Promise<ContestEntryRoundMatchPredictionSaveResult> {
  return gamePicks.save({ contestEntryId, sportEventId, contestSeasonSlotId, at, decide: () => change });
}
