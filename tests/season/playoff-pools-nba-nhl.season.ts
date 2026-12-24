/**
 * Bracket and playoff survivor pools on the NBA's and the NHL's played postseasons (test code,
 * #3290 slice D2): best-of-seven series, the NBA's after a play-in whose winners take seats.
 * The cases are `playoff-pools.ts`'s; the rows are split so that each season job stays near its
 * time budget.
 *
 * The shapes these sets stand for (from the reference rows; compare a new league's against them):
 * - NBA: a PLAY_IN slot of single games with play-in links that feed the first round's seats, then
 *   four FIXED best-of-seven rounds, seeded in two groups.
 * - NHL: four FIXED best-of-seven rounds, no play-in, no byes, seeded in two groups.
 */
import { describePlayoffPools } from './playoff-pools';

describePlayoffPools('Series', [
  { folder: 'basketball-2026-nba-playoffs/nba', eventExternalId: 'nba-playoffs-2026' },
  { folder: 'hockey-2026-nhl-playoffs/nhl', eventExternalId: 'nhl-playoffs-2026' },
]);
