/**
 * A Game in play at a time (#2009), the one home of that rule (#3006): one in progress, or one
 * scheduled that is due for scores (`isScheduledGameDueForScores`): its kickoff has come, but not
 * more than the overdue wait ago (a finished, cancelled or postponed Game is not). The kickoff is
 * `gameKickoffOf`'s (Game 1's is its Match's, #2947). A kickoff the feed sent as a day only (#3098)
 * is due across its whole day in its sport league's time zone (`dayOnlyDay`) and the wait after,
 * which SQL cannot work out per row: a read first takes the scheduled day-only Games within the band
 * of that window (`dayOnlyGamesDueInLeagues`, `dayOnlyGamesDueOnEvents`) and asks the domain rule which are due. The sync
 * tick reads the live events through it, and an event's own notification is recorded on the Games it
 * picks (#2008), so the quiet check and the notification agree on which Games are in play.
 */
import type { Prisma } from '@prisma/client';
import { DAY_MS, DAY_ONLY_BAND_MS, DECIDED_MATCH_STATUSES, gameKickoffWithPrecisionOf, isScheduledGameDueForScores, MatchStatus, PeriodKind, scoresDueSince, StartPrecision } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import type { RepositoryClient } from '../core/repository-client';
import { gameKickoffWhere } from './prisma-game-kickoff';

/** Any client that reads Games, the events owner's included. */
type GameReads = Pick<RepositoryClient, 'sportEventRoundMatchGame'> | Pick<ClientFor<'events'>, 'sportEventRoundMatchGame'>;

/**
 * The scheduled day-only Games among those `games` names that are due for scores at `now`
 * (`isScheduledGameDueForScores` in their sport league's time zone), by id: the day has begun, and
 * has not ended more than the wait ago. Only those stored within the band of the window are read: a
 * day whose UTC day is further off is not due in any zone.
 * Due: a scheduled day-only Game whose day has begun and not ended more than the wait ago: the read that takes these ids syncs its scores.
 */
async function dayOnlyGamesDue(prisma: GameReads, now: Date, games: Prisma.SportEventRoundMatchGameWhereInput): Promise<string[]> {
  const stored = await prisma.sportEventRoundMatchGame.findMany({
    where: {
      status: MatchStatus.SCHEDULED,
      ...games,
      ...gameKickoffWhere({ lte: new Date(now.getTime() + DAY_ONLY_BAND_MS), gte: new Date(scoresDueSince(now).getTime() - DAY_MS - DAY_ONLY_BAND_MS) }, StartPrecision.DATE),
    },
    select: {
      id: true,
      gameNumber: true,
      scheduledDate: true,
      scheduledDatePrecision: true,
      match: { select: { scheduledDate: true, scheduledDatePrecision: true } },
      eventSlot: { select: { sportEvent: { select: { sportLeague: { select: { timeZone: true } } } } } },
    },
    orderBy: { id: 'asc' },
  });
  return stored.flatMap((game) => {
    const kickoff = gameKickoffWithPrecisionOf(game, game.match);
    return kickoff !== null && isScheduledGameDueForScores(kickoff, game.eventSlot.sportEvent.sportLeague.timeZone, now) ? [game.id] : [];
  });
}

/**
 * The day-only Games of these sport leagues due for scores at `now`, by id: what a sync tick takes
 * into its live events and box score reads.
 *
 * Don't use for a provider's notification: `dayOnlyGamesDueOnEvents` reads only the events it names.
 */
export function dayOnlyGamesDueInLeagues(prisma: GameReads, now: Date, sportLeagueIds: readonly string[]): Promise<string[]> {
  return dayOnlyGamesDue(prisma, now, { eventSlot: { sportEvent: { sportLeagueId: { in: [...sportLeagueIds] } } } });
}

/**
 * The day-only Games of these events due for scores at `now`, by id: what a provider's
 * notification takes into its write of the Games in play on the events it names.
 *
 * Don't use for a sync tick: `dayOnlyGamesDueInLeagues` reads the sport leagues it was asked for.
 */
export function dayOnlyGamesDueOnEvents(prisma: GameReads, now: Date, sportEventIds: readonly string[]): Promise<string[]> {
  return dayOnlyGamesDue(prisma, now, { sportEventId: { in: [...sportEventIds] } });
}

/** The Games in play at `now`, given the day-only Games due for scores then (`dayOnlyGamesDueInLeagues`, `dayOnlyGamesDueOnEvents`). */
export function gameInPlayWhere(now: Date, dayOnlyDue: readonly string[]): Prisma.SportEventRoundMatchGameWhereInput {
  return {
    OR: [
      { status: MatchStatus.IN_PROGRESS },
      { status: MatchStatus.SCHEDULED, ...gameKickoffWhere({ lte: now, gte: scoresDueSince(now) }, StartPrecision.DATE_TIME) },
      { status: MatchStatus.SCHEDULED, id: { in: [...dayOnlyDue] } },
    ],
  };
}

/**
 * The Games still before their first period's score: `isBeforeFirstPeriodScore` in a query. For
 * which contests played on one Game can still be drawn (#1773, #4560).
 * Don't use for: whether a Game is under way or due for scores (`gameInPlayWhere`).
 */
export const GAME_BEFORE_FIRST_PERIOD_SCORE_WHERE = {
  status: { notIn: [...DECIDED_MATCH_STATUSES] },
  sideResults: { none: { periodScores: { some: { kind: PeriodKind.REGULAR, periodNumber: 1 } } } },
} satisfies Prisma.SportEventRoundMatchGameWhereInput;
