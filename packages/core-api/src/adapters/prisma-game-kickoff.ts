/**
 * A Game's kickoff as a Prisma filter (#2923): `gameKickoffOf` in a query. Game 1's kickoff is its
 * match's, which the game slate keeps current; a later game of a series keeps its own. A read that
 * filters Games by when they start goes through this, never through the Game's own column alone.
 */
import type { Prisma } from '@prisma/client';
import { StartPrecision } from '@poolmaster/shared/domain';

/** Games whose kickoff passes `kickoff`; with `precision`, only a kickoff the feed sent that precisely (#3068). */
export function gameKickoffWhere(kickoff: Prisma.DateTimeNullableFilter | null, precision?: StartPrecision): Prisma.SportEventRoundMatchGameWhereInput {
  const start = { scheduledDate: kickoff, ...(precision !== undefined && { scheduledDatePrecision: precision }) };
  return {
    OR: [
      { gameNumber: 1, match: start },
      { gameNumber: { gt: 1 }, ...start },
    ],
  };
}

/** Games whose kickoff is missing its time (#3068): none at all, or a day the feed sent with no time. */
export function gameKickoffTimeMissingWhere(): Prisma.SportEventRoundMatchGameWhereInput {
  return { OR: [gameKickoffWhere(null), gameKickoffWhere({ not: null }, StartPrecision.DATE)] };
}
