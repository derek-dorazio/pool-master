/**
 * A Game in play at a time (#2009), the one home of that rule (#3006): one in progress, or one
 * scheduled whose kickoff has come but not more than the overdue wait ago (a finished, cancelled or
 * postponed Game is not). The kickoff is `gameKickoffOf`'s (Game 1's is its Match's, #2947). The
 * sync tick reads the live events through it, and an event's own notification is recorded on the
 * Games it picks (#2008), so the quiet check and the notification agree on which Games are in play.
 */
import type { Prisma } from '@prisma/client';
import { MatchStatus, scoresDueSince } from '@poolmaster/shared/domain';
import { gameKickoffWhere } from './prisma-game-kickoff';

export function gameInPlayWhere(now: Date): Prisma.SportEventRoundMatchGameWhereInput {
  return {
    OR: [
      { status: MatchStatus.IN_PROGRESS },
      { status: MatchStatus.SCHEDULED, ...gameKickoffWhere({ lte: now, gte: scoresDueSince(now) }) },
    ],
  };
}
