/**
 * When a Game's result is overdue (#2013): it should have ended, from its scheduled start plus its
 * provider league's typical game length, more than OVERDUE_AFTER_MS ago, and it is still scheduled
 * or in progress. The sync tick raises a GAME_OVERDUE finding for it, and resolves the finding
 * once the Game is no longer overdue. A finished, cancelled or postponed Game never is, nor one
 * with no scheduled start.
 *
 * A Game the feed postponed waits for its new date. Once it is still POSTPONED more than
 * POSTPONED_NO_DATE_AFTER_MS after its scheduled start, it has no new date, and the tick raises
 * GAME_POSTPONED_NO_DATE in its place. Only the feed's POSTPONED makes a Game postponed: silence
 * leaves it scheduled, so it is overdue instead.
 */
import { MatchStatus, StartPrecision } from '@poolmaster/contract';
import { dayOnlyStartDay } from './lock-time';
import type { StartWithPrecision } from './slot-matching';

/** How long after its expected end a Game's missing result counts as overdue: 4 hours (Derek, 2026-11-18). */
export const OVERDUE_AFTER_MS = 4 * 60 * 60 * 1000;

const MINUTE_MS = 60 * 1000;

/** The Game statuses still waiting on a result: the ones a Game can be overdue in. */
const AWAITING_RESULT_STATUSES: readonly MatchStatus[] = [MatchStatus.SCHEDULED, MatchStatus.IN_PROGRESS];

/**
 * When a Game's kickoff lets play begin (#3098): a timed kickoff is one instant; a kickoff the feed
 * sent as a day only may be played at any time in that day, from its local midnight to the next in
 * the sport league's time zone (`dayOnlyStartDay`, the day's one owner). The scores window, the
 * overdue wait and when play got under way all read a kickoff through this.
 */
export function gameStartSpan(kickoff: StartWithPrecision, timeZone: string): { earliest: Date; latest: Date } {
  if (kickoff.precision !== StartPrecision.DATE) return { earliest: kickoff.at, latest: kickoff.at };
  const day = dayOnlyStartDay(kickoff.at, timeZone);
  return { earliest: day.begins, latest: day.ends };
}

/**
 * One Game as the overdue check reads it: its status, the latest its play may have begun
 * (`gameStartSpan`'s latest: a timed kickoff, or a day-only kickoff's day's end, #3098), or null with
 * no kickoff, and when the Game was placed (its row's creation, #3278).
 */
export interface OverdueGameFacts {
  status: MatchStatus;
  latestStart: Date | null;
  placedAt: Date;
}

/**
 * When the Game's wait for its result began, or null while it is not overdue at `now`: its scheduled
 * start plus `typicalGameMinutes`, or when it was placed if that is later (#3278: a feed that places
 * a Game after it was played gives its scores read the whole wait), once that is more than
 * OVERDUE_AFTER_MS behind `now` and the Game is still scheduled or in progress. How late it is runs
 * from the time this returns.
 */
export function gameOverdueExpectedEnd(game: OverdueGameFacts, typicalGameMinutes: number, now: Date): Date | null {
  if (!AWAITING_RESULT_STATUSES.includes(game.status) || game.latestStart === null) return null;
  const expectedEnd = new Date(Math.max(game.latestStart.getTime() + typicalGameMinutes * MINUTE_MS, game.placedAt.getTime()));
  return now.getTime() - expectedEnd.getTime() > OVERDUE_AFTER_MS ? expectedEnd : null;
}

/**
 * How long after its scheduled start a postponed Game may wait for its new date before it counts
 * as having none: 24 hours, since a league usually reschedules a postponed game within a day.
 */
export const POSTPONED_NO_DATE_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * When a postponed Game's wait for a new date began, or null while it is not waiting past
 * POSTPONED_NO_DATE_AFTER_MS at `now`: its scheduled start, once it is still POSTPONED more than
 * that wait after it. The feed's new date moves the start, which ends the wait.
 */
export function gamePostponedWaitStart(game: OverdueGameFacts, now: Date): Date | null {
  if (game.status !== MatchStatus.POSTPONED || game.latestStart === null) return null;
  return now.getTime() - game.latestStart.getTime() > POSTPONED_NO_DATE_AFTER_MS ? game.latestStart : null;
}

/**
 * The latest start a Game may have and be overdue at `now`, whatever its typical length: a reader
 * need only look at Games whose latest start (`gameStartSpan`) is before this; a day-only kickoff's
 * stored day is always before its day's end, so a reader may filter on it. A postponed Game waits longer
 * (POSTPONED_NO_DATE_AFTER_MS), so it is behind this cutoff too.
 */
export function overdueStartCutoff(now: Date): Date {
  return new Date(now.getTime() - OVERDUE_AFTER_MS);
}

/** When a slot's play ended, as the SLOT_NOT_SETTLED wait reads it (#3301). */
export interface SlotPlayEndFacts {
  /** The kickoff of each of its Matches; null for one with none. */
  matchKickoffs: ReadonlyArray<Date | null>;
  /** When the feed called its play final; null when it has not. */
  feedFinalAt: Date | null;
  /** The slot's posted end; null when it has none. */
  endsAt: Date | null;
}

/**
 * Since when a slot played but not settled (`isSlotPlayedNotSettled`) has waited for its settle
 * (#3301): a whole `typicalGameMinutes`, its provider league's typical game length, after its play
 * ended, which is the expected end of its last Match (its kickoff plus that length) or the feed's
 * final, whichever is later; with neither, its posted end. Null when it has none of these, or the
 * league has no typical length: such a slot is never judged. A slot whose wait ends after `now`
 * is not yet due.
 */
export function slotSettleDueSince(slot: SlotPlayEndFacts, typicalGameMinutes: number | undefined, now: Date): Date | null {
  if (typicalGameMinutes === undefined) return null;
  const typicalMs = typicalGameMinutes * MINUTE_MS;
  const ends = [
    ...slot.matchKickoffs.flatMap((kickoff) => (kickoff === null ? [] : [kickoff.getTime() + typicalMs])),
    ...(slot.feedFinalAt === null ? [] : [slot.feedFinalAt.getTime()]),
  ];
  const playEnded = ends.length > 0 ? Math.max(...ends) : slot.endsAt?.getTime() ?? null;
  if (playEnded === null) return null;
  const dueSince = playEnded + typicalMs;
  return dueSince <= now.getTime() ? new Date(dueSince) : null;
}
