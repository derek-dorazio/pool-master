/**
 * Bracket and playoff survivor pools on the NCAA hockey tournaments as played (test code, #3290
 * slice D2): a 16-team field of single games to a Frozen Four. The cases are `playoff-pools.ts`'s.
 *
 * The shapes these sets stand for (from the reference rows; compare a new league's against them):
 * - NCAA men's hockey: four FIXED single-game rounds from a 16-team field, seeded in four regions.
 * - NCAA women's hockey: a PLAY_IN slot whose links feed unseeded quarterfinal seats, beside
 *   seeded byes into the quarterfinals, then FIXED single games.
 */
import { describePlayoffPools } from './playoff-pools';

describePlayoffPools('College hockey', [
  { folder: 'hockey-2026-ncaa-tournaments/ncaamh', eventExternalId: 'ncaamh-tournament-2026' },
  { folder: 'hockey-2026-ncaa-tournaments/ncaawh', eventExternalId: 'ncaawh-tournament-2026' },
]);
