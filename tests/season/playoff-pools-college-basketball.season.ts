/**
 * Bracket and playoff survivor pools on the NCAA basketball tournaments as played (test code,
 * #3290 slice D2): 64 single games after a First Four, rounds over several days. The hockey
 * tournaments are `playoff-pools-college-hockey.season.ts`. The cases are `playoff-pools.ts`'s.
 *
 * The shape it stands for (from the reference rows; compare a new league's against it): a PLAY_IN
 * slot of First Four seats with no seed line, then 64 FIXED single games to the final, seeded by
 * region. NCAA women's basketball has the same rows, so its own pools are not run again.
 */
import { describePlayoffPools } from './playoff-pools';

describePlayoffPools('College', [
  { folder: 'basketball-2026-ncaa-tournaments/ncaamb', eventExternalId: 'ncaam-tournament-2026' },
]);
