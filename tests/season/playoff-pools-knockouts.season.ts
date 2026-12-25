/**
 * Bracket and playoff survivor pools on single-game knockouts as played (test code, #3290 slice
 * D2): the NFL's reseeded rounds with byes, the College Football Playoff's window-placed games,
 * MLS's wild card and best-of-three series whose draws go to a shoot-out, and the NWSL's. The
 * tournaments' knockouts are `playoff-pools-tournaments.season.ts`. The cases are
 * `playoff-pools.ts`'s.
 *
 * The shapes these sets stand for (from the reference rows; compare a new league's against them):
 * - NFL: four RESEEDED single-game rounds with byes (the 1 seeds seated on the second round).
 * - CFP: four FIXED single-game rounds with byes (four seeds seated on the quarterfinals).
 * - MLS: a PLAY_IN wild card game linked to a seat, a FIXED best-of-three round whose draws go to
 *   a shoot-out, then single games.
 * - NWSL: three FIXED single-game rounds from eight seeds in one group.
 */
import { describePlayoffPools } from './playoff-pools';

describePlayoffPools('Knockouts', [
  { folder: 'american-football-2026-nfl-playoffs/nfl', eventExternalId: 'nfl-playoffs-2025-season', sweepstake: true },
  { folder: 'american-football-2025-cfp/ncaamf', eventExternalId: 'cfp-2025-26' },
  // MLS's set holds its regular season too, which `played-set.season.ts` plays to the end.
  { folder: 'soccer-2025-mls/mls', eventExternalId: 'mls-cup-playoffs-2025', postseasonAlone: true },
  { folder: 'soccer-2025-nwsl-playoffs/nwsl', eventExternalId: 'nwsl-playoffs-2025' },
]);
