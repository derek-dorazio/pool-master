/**
 * A Game's kickoff as a Prisma filter (#2923): `gameKickoffOf` in a query. Game 1's kickoff is its
 * match's, which the game slate keeps current; a later game of a series keeps its own. A read that
 * filters Games by when they start goes through this, never through the Game's own column alone.
 */
import type { Prisma } from '@prisma/client';

export function gameKickoffWhere(kickoff: Prisma.DateTimeNullableFilter | null): Prisma.SportEventRoundMatchGameWhereInput {
  return {
    OR: [
      { gameNumber: 1, match: { scheduledDate: kickoff } },
      { gameNumber: { gt: 1 }, scheduledDate: kickoff },
    ],
  };
}
