/**
 * A Game in play at a time (#2009), the one home of that rule (#3006): one in progress, or one
 * scheduled that is due for scores (`isScheduledGameDueForScores`): its kickoff has come, but not
 * more than the overdue wait ago (a finished, cancelled or postponed Game is not). The kickoff is
 * `gameKickoffOf`'s (Game 1's is its Match's, #2947). A kickoff the feed sent as a day only (#3098)
 * is due across its whole day in its sport league's time zone (`dayOnlyStartDay`) and the wait after,
 * which SQL cannot work out per row: a read first takes the scheduled day-only Games within the band
 * of that window (`dayOnlyGamesDueForScoresInBand`) and asks the domain rule which are due. The sync
 * tick reads the live events through it, and an event's own notification is recorded on the Games it
 * picks (#2008), so the quiet check and the notification agree on which Games are in play.
 */
import type { Prisma } from '@prisma/client';
import { DAY_MS, DAY_ONLY_START_BAND_MS, gameKickoffWithPrecisionOf, isScheduledGameDueForScores, MatchStatus, scoresDueSince, StartPrecision } from '@poolmaster/shared/domain';
import type { RepositoryClient } from '../core/repository-client';
import { gameKickoffWhere } from './prisma-game-kickoff';

/** Which Games a day-only pre-read may answer: those of the sport leagues a tick reads, or of the events a notification names. */
export type DayOnlyGameScope = { readonly sportLeagueIds: readonly string[] } | { readonly sportEventIds: readonly string[] };

/**
 * The scheduled Games whose kickoff the feed sent as a day only that are due for scores at `now`
 * (`isScheduledGameDueForScores` in their sport league's time zone), by id. Only those stored within
 * the band of the window are read: a day whose UTC day is further off is not due in any zone. The
 * read is scoped as the read it feeds is: the sport leagues a sync tick asked for, or the events a
 * notification names.
 * Cases:
 * - by-league: the Games of the sport leagues a sync tick reads (live events, box scores)
 * - by-event: the Games of the events a provider notification names (its notification write)
 * Due: a scheduled day-only Game whose day has begun and not ended more than the wait ago: the read that takes these ids syncs its scores.
 */
export async function dayOnlyGamesDueForScoresInBand(prisma: Pick<RepositoryClient, 'sportEventRoundMatchGame'>, now: Date, scope: DayOnlyGameScope): Promise<string[]> {
  const games = await prisma.sportEventRoundMatchGame.findMany({
    where: {
      status: MatchStatus.SCHEDULED,
      ...('sportLeagueIds' in scope
        ? { eventSlot: { sportEvent: { sportLeagueId: { in: [...scope.sportLeagueIds] } } } }
        : { sportEventId: { in: [...scope.sportEventIds] } }),
      ...gameKickoffWhere({ lte: new Date(now.getTime() + DAY_ONLY_START_BAND_MS), gte: new Date(scoresDueSince(now).getTime() - DAY_MS - DAY_ONLY_START_BAND_MS) }, StartPrecision.DATE),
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
  return games.flatMap((game) => {
    const kickoff = gameKickoffWithPrecisionOf(game, game.match);
    return kickoff !== null && isScheduledGameDueForScores(kickoff, game.eventSlot.sportEvent.sportLeague.timeZone, now) ? [game.id] : [];
  });
}

/** The Games in play at `now`, given the day-only Games due for scores then (`dayOnlyGamesDueForScoresInBand`). */
export function gameInPlayWhere(now: Date, dayOnlyDue: readonly string[]): Prisma.SportEventRoundMatchGameWhereInput {
  return {
    OR: [
      { status: MatchStatus.IN_PROGRESS },
      { status: MatchStatus.SCHEDULED, ...gameKickoffWhere({ lte: now, gte: scoresDueSince(now) }, StartPrecision.DATE_TIME) },
      { status: MatchStatus.SCHEDULED, id: { in: [...dayOnlyDue] } },
    ],
  };
}
