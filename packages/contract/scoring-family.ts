import { explicitOrder } from './enum-order';

/**
 * How a sport's results are stored and turned into a participant's score. Several sports share
 * one family (tennis and March Madness are both head to head), and each family owns one
 * set of result extension tables. A family is added with the code that serves it.
 */
export const ScoringFamily = {
  /** Lowest total wins, counted in strokes: golf. */
  STROKE_PLAY: 'STROKE_PLAY',
  /** Points by finishing place from the contest's place points: horse racing (#622). */
  FINISH_POSITION: 'FINISH_POSITION',
  /**
   * Results are matches, who beat whom (#698): basketball's bracket now, later pick'em seasons.
   * Its knockout scoring definition (points per round won plus an upset bonus) is #699.
   */
  HEAD_TO_HEAD: 'HEAD_TO_HEAD',
} as const;
export type ScoringFamily = (typeof ScoringFamily)[keyof typeof ScoringFamily];
/** As declared: the order the families were added in, which no screen shows. */
export const ScoringFamilyOrder = explicitOrder<ScoringFamily>({
  [ScoringFamily.STROKE_PLAY]: 0,
  [ScoringFamily.FINISH_POSITION]: 1,
  [ScoringFamily.HEAD_TO_HEAD]: 2,
});
