/**
 * Bracket and playoff survivor pools on the WNBA's, MLB's and the PWHL's played postseasons (test
 * code, #3290 slice D2): series of different lengths, MLB's after a wild card round with byes.
 * The PWHL runs its survivor pool only: its final is stated only after the semifinals, so a
 * bracket can't be made before play (#3836). The cases are `playoff-pools.ts`'s.
 *
 * The shapes these sets stand for (from the reference rows; compare a new league's against them):
 * - WNBA: three FIXED rounds of best-of-three, best-of-five and best-of-seven, one seed group.
 * - MLB: four FIXED series rounds (best of three, five, seven, seven) with byes: seeds seated
 *   on the second round, in two groups.
 * - PWHL: two FIXED best-of-five rounds with no seats; its final is stated only after the
 *   semifinals, so it runs its survivor pool only (#3836).
 */
import { ContestType } from '@poolmaster/shared/domain';
import { describePlayoffPools } from './playoff-pools';

describePlayoffPools('Series', [
  { folder: 'basketball-2026-wnba-playoffs/wnba', eventExternalId: 'wnba-playoffs-2026' },
  { folder: 'baseball-2026-mlb-postseason/mlb', eventExternalId: 'mlb-postseason-2026' },
  // A bracket pool joins once #3836 settles whether a bracket setup is offered here.
  { folder: 'hockey-2026-pwhl-playoffs/pwhl', eventExternalId: 'pwhl-playoffs-2026', pools: [ContestType.SURVIVOR] },
]);
