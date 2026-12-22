import type { AdminEntryConsequence, AdminEntryConsequences } from '../../packages/core-api/src/modules/admin-overrides/admin-entry-consequence';
import type { ResultChange } from '../../packages/core-api/src/modules/scoring-families/settled-slot-corrections';

/** No settled slot behind any entry: what an entry answers when its change reaches no settled contest. */
export const NOTHING_SETTLED: AdminEntryConsequence = { automaticResettle: null, resettleQueued: null, scheduleComplete: null };

/**
 * An entry's settled-slot step that answers `answer` and records the changes each entry asked
 * about, in order: for a unit test of an entry route (#3284).
 */
export function recordingEntryConsequences(answer: AdminEntryConsequence = NOTHING_SETTLED) {
  const asked: ResultChange[][] = [];
  let wrote = 0;
  const consequences: Pick<AdminEntryConsequences, 'beforeWrite' | 'afterWrite'> = {
    beforeWrite: async (changes) => { asked.push([...changes]); return { automaticResettle: answer.automaticResettle }; },
    afterWrite: async () => { wrote += 1; return answer; },
  };
  return { consequences, asked, answered: () => wrote };
}
