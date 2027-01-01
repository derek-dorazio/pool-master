/**
 * Which draw serves which contest type (#4560), as the engine registries say which engine does.
 * The composition root fills the record. It is exhaustive: a contest type whose definition says it
 * has an automatic draw (`ContestTypeDefinition.hasAutomaticDraw`) does not compile without its
 * draw here. The sweep and the job know no contest type.
 */

import type { AutomaticDrawContestType } from '@poolmaster/shared/domain';
import type { BackgroundJobAnswer } from '../background-jobs/background-job-outcome';

/**
 * Draws one contest at its lock, if it is still due, and answers what its job records. It reads the
 * contest again itself: one drawn already, or no longer due, answers DISCARD_BACKGROUND_JOB. What
 * keeps a contest from being drawn is the draw's own to report (a finding, a held-back row).
 */
export type AutomaticDraw = (contestId: string) => Promise<BackgroundJobAnswer>;

/** Each drawn contest type's draw. */
export type AutomaticDraws = Readonly<Record<AutomaticDrawContestType, AutomaticDraw>>;
