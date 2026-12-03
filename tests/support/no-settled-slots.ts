/**
 * The result writers' settled-slot step (18.B) for tests that never change a settled result: no
 * slot of the event has completed, and nothing is raised.
 */
import type { SettledSlotCorrections } from '../../packages/core-api/src/modules/scoring-families/settled-slot-corrections';

export const NO_SETTLED_SLOTS: { settledSlots: Pick<SettledSlotCorrections, 'raiseIfSettled'> } = {
  settledSlots: { raiseIfSettled: () => Promise.resolve() },
};

/** A findings service that raises nothing and holds no waived finding, for writers handed one they never use. */
export const NO_FINDINGS_RAISED: { raise: () => Promise<void>; waivedValuesOfSource: () => Promise<Set<string>> } = {
  raise: () => Promise.resolve(),
  waivedValuesOfSource: () => Promise.resolve(new Set<string>()),
};
