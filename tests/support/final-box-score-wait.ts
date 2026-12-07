/**
 * The final box score wait (#2670) for a settlement test that is not about it: no Game of a
 * contest picking players waits on its final box score, so the contest settles as its slots stand.
 */
import type { FinalBoxScoreWait } from '../../packages/core-api/src/modules/ingestion/stats/final-box-score-wait';

export const NO_FINAL_BOX_SCORE_WAIT: Pick<FinalBoxScoreWait, 'waitingOn'> = { waitingOn: async () => null };
