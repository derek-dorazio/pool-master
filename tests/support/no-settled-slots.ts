/**
 * The Match result writer's correction deps (18.B) for tests that never correct a settled result:
 * no slot of the event has completed, and nothing is raised.
 */
import type { MatchResultServiceDeps } from '../../packages/core-api/src/modules/scoring-families/head-to-head/match-result-service';

export const NO_FINDINGS_RAISED: MatchResultServiceDeps['findings'] = { raise: () => Promise.resolve() };

export const NO_SETTLED_SLOTS: Pick<MatchResultServiceDeps, 'slots' | 'findings'> = {
  slots: { findBySportEvent: () => Promise.resolve([]) },
  findings: NO_FINDINGS_RAISED,
};
