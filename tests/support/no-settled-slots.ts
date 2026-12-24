/**
 * The result writers' settled-slot step (18.B) for tests that never change a settled result: no
 * slot of the event has completed, and nothing is raised.
 */
import type { SettledSlotCorrections } from '../../packages/core-api/src/modules/scoring-families/settled-slot-corrections';

export const NO_SETTLED_SLOTS: { settledSlots: Pick<SettledSlotCorrections, 'raiseIfSettled' | 'settledOf' | 'askEach'> } = {
  settledSlots: { raiseIfSettled: () => Promise.resolve(), settledOf: () => Promise.resolve([]), askEach: (changes) => Promise.resolve(changes.map((change) => ({ change, asked: { sportEventId: change.sportEventId, seasonSlotIds: change.seasonSlotIds, gameIds: change.changedGames.map((game) => game.id), settled: [] } }))) },
};

/** A findings service that raises nothing, for writers handed one they never use. */
export const NO_FINDINGS_RAISED: { raise: () => Promise<void> } = {
  raise: () => Promise.resolve(),
};
