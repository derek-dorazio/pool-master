/**
 * Bracket and playoff survivor pools on soccer tournaments' knockouts as played (test code, #3290
 * slice D2): Copa América and the Euro after their group stages, and the NCAA tournaments, whose
 * leagues offer no survivor setup, so they run their bracket pool only. The Champions League joins
 * with #3837, the Women's World Cup with #3772. The cases are `playoff-pools.ts`'s.
 *
 * The shapes these sets stand for (from the reference rows; compare a new league's against them):
 * - Copa América: FIXED single games from group places, with a THIRD_PLACE slot before the final.
 * - Euro: FIXED single games from group places, four of them third-placed teams whose group each
 *   Season sets.
 * - NCAA men's soccer: 32 unseeded first-round seats with seeded byes into the second round.
 * - NCAA women's soccer: 64 first-round seats, 32 of them unseeded, no byes.
 */
import { ContestType } from '@poolmaster/shared/domain';
import { describePlayoffPools } from './playoff-pools';

describePlayoffPools('Tournaments', [
  { folder: 'soccer-2024-copa-america/copa-america', eventExternalId: 'copa-america-2024' },
  { folder: 'soccer-2024-uefa-euro/euro', eventExternalId: 'uefa-euro-2024' },
  { folder: 'soccer-2025-ncaa-tournaments/ncaams', eventExternalId: 'ncaam-soccer-tournament-2025', pools: [ContestType.BRACKET] },
  { folder: 'soccer-2025-ncaa-tournaments/ncaaws', eventExternalId: 'ncaaw-soccer-tournament-2025', pools: [ContestType.BRACKET] },
]);
