/**
 * Bracket and playoff survivor pools on the World Cup's knockout as played (test code, #3853): the
 * group stage is played first, then the knockout, a row of its own because the group stage makes
 * it the longest of the playoff pool rows. The cases are `playoff-pools.ts`'s.
 *
 * The shape this set stands for (from the reference rows; compare a new league's against it):
 * FIXED single games from group places over five rounds, eight of the round of 32's seats
 * third-placed teams whose group each Season sets, with a THIRD_PLACE slot before the final. A
 * bracket entry picks the third-place game between the teams it picked to lose the semifinals.
 */
import { describePlayoffPools } from './playoff-pools';

describePlayoffPools('World Cup', [
  { folder: 'soccer-2026-fifa-world-cup/world-cup', eventExternalId: 'fifa-world-cup-2026' },
]);
