import { AdminEntryReach } from '@poolmaster/shared/domain';
import type { AdminEntryConsequences, SettledResultEntryConsequence } from '../../packages/core-api/src/modules/admin-overrides/admin-entry-consequence';
import type { ResultChange, SettledSlotsAsked } from '../../packages/core-api/src/modules/scoring-families/settled-slot-corrections';

/** No settled slot behind any entry: what an entry answers when its change reaches no settled contest. */
export const NOTHING_SETTLED: SettledResultEntryConsequence = { reach: AdminEntryReach.SETTLED_RESULT, automaticResettle: null, resettleQueued: null };

/**
 * An entry's settled-slot step that answers `answer` and records the changes each entry asked
 * about, in order, with each event it resolved a feed correction on: for a unit test of an entry route (#3284).
 */
export function recordingEntryConsequences(answer: SettledResultEntryConsequence = NOTHING_SETTLED) {
  const asked: ResultChange[][] = [];
  /** Each event an entry resolved its feed correction past the window on (#3798), in order. */
  const feedCorrectionsResolved: string[] = [];
  let wrote = 0;
  const consequences: Pick<AdminEntryConsequences, 'beforeWrite' | 'afterWrite' | 'resolveFeedCorrection'> = {
    beforeWrite: async (changes) => { asked.push([...changes]); return { automaticResettle: answer.automaticResettle, settled: settledAskedOf(changes) }; },
    afterWrite: async () => { wrote += 1; return answer; },
    resolveFeedCorrection: async (sportEventId) => { feedCorrectionsResolved.push(sportEventId); },
  };
  return { consequences, asked, answered: () => wrote, feedCorrectionsResolved };
}

/**
 * The settled slots the recording step hands an entry's writer for its one change (#3731): the
 * change's slots and Games, none of them settled; null for several changes, as the step answers.
 */
export function settledAskedOf(changes: readonly ResultChange[]): SettledSlotsAsked | null {
  const [only] = changes;
  if (changes.length !== 1) return null;
  return { sportEventId: only.sportEventId, seasonSlotIds: [...only.seasonSlotIds], gameIds: only.changedGames.map((game) => game.id), settled: [] };
}
