/**
 * What the sync tick queues (#2009): the rules that decide which league's events sync, which
 * event's field and which event's scores are due, read by the tick and by nothing else. They read
 * dates the model holds (a Season slot's start, a Game's start and status, a job's last run),
 * never an event's status, which slice 14 writes from its Games.
 */

import { StartPrecision } from '@poolmaster/contract';
import { gameStartSpan, overdueStartCutoff } from './game-overdue';
import type { StartWithPrecision } from './slot-matching';

/** How often the sync tick runs: every due sync waits at most this long to be queued. */
export const SYNC_TICK_MS = 60_000;

/** How early within a tick a sync may come due, so a tick's own lag never skips one. */
const DUE_SLACK_MS = 5_000;

/**
 * Whether a sync that last ran at `lastRunAt` is due again at `now` on its `intervalMs`: always
 * when it never ran. An interval shorter than a tick comes due every tick.
 */
export function isSyncDue(lastRunAt: Date | undefined, intervalMs: number, now: Date): boolean {
  return lastRunAt === undefined || now.getTime() - lastRunAt.getTime() >= intervalMs - DUE_SLACK_MS;
}

/** A Season slot as the field window reads it: its league, its start, and the event played in it. */
export interface FieldWindowSlot {
  sportLeagueId: string;
  /** The slot's start: its first Game's (the Season slot's `startsAt`, the earliest of its Games). */
  startsAt: Date;
  sportEventId: string;
}

/**
 * The events whose field the tick syncs (#2009): those of each league's next slot. A league's
 * next slot is its earliest slot not yet started, across every competition of its Seasons, so of
 * two overlapping competitions (the CFP beside the bowls) the next is the earlier start, not the
 * next in a list. Every slot starting then is next. Each event once, in the order given.
 */
export function fieldWindowEventIds(slots: readonly FieldWindowSlot[], now: Date): string[] {
  const nextStart = new Map<string, number>();
  for (const slot of slots) {
    const startsAt = slot.startsAt.getTime();
    if (startsAt <= now.getTime()) continue;
    const earliest = nextStart.get(slot.sportLeagueId);
    if (earliest === undefined || startsAt < earliest) nextStart.set(slot.sportLeagueId, startsAt);
  }
  const eventIds = slots
    .filter((slot) => nextStart.get(slot.sportLeagueId) === slot.startsAt.getTime())
    .map((slot) => slot.sportEventId);
  return [...new Set(eventIds)];
}

/**
 * The earliest scheduled start a due Game may have (#2009): a Game left SCHEDULED past this may be
 * overdue (`overdueStartCutoff`), which the tick raises as a GAME_OVERDUE finding, and polling it
 * again changes nothing, so it waits for its event's next Game or a root admin's Sync now.
 */
export function scoresDueSince(now: Date): Date {
  return overdueStartCutoff(now);
}

/**
 * Whether a scheduled Game is due for scores at `now` (#2009, #3098): its kickoff has come (the
 * earliest its play may begin, `gameStartSpan`) and the latest its play may have begun is not more
 * than the overdue wait ago (`scoresDueSince`). A day-only kickoff stays due across its whole day in
 * its league's time zone and the wait after, so a Game whose feed never sends a time is still scored.
 */
export function isScheduledGameDueForScores(kickoff: StartWithPrecision, timeZone: string, now: Date): boolean {
  const span = gameStartSpan(kickoff, timeZone);
  return span.earliest.getTime() <= now.getTime() && span.latest.getTime() >= scoresDueSince(now).getTime();
}

/**
 * Whether a Game's kickoff is already behind the scores window at `now` (#3278): the latest its play
 * may have begun (`gameStartSpan`) is more than the overdue wait ago (`scoresDueSince`), so the tick
 * never polls it (`isScheduledGameDueForScores`). A feed that places such a Game has its scores read
 * at once.
 */
export function isGamePastScoresWindow(kickoff: StartWithPrecision, timeZone: string, now: Date): boolean {
  return gameStartSpan(kickoff, timeZone).latest.getTime() < scoresDueSince(now).getTime();
}

/**
 * When play got under way in an event's Games in play (#1499, #3558): the earliest among them of
 * each Game's recorded play start (`playStartedAt`, written by its status owner when it moved to
 * IN_PROGRESS), or, for a Game with none, its timed kickoff: the feed never moved it, which is what
 * the quiet alarm exists to catch. A day-only kickoff (#3098) says only that play may begin that
 * day, so a day-only Game with no recorded start gives nothing. Null when no Game gives a time,
 * since a row's last change is not when play began. The games are those the sync due-work reader
 * read as in play (`gameInPlayWhere`, #3006): that query is the one home of the in-play rule, so
 * nothing here judges the window again. The quiet alarm and NO_PROVIDER_LIVE_SCORES read only this.
 */
export function playUnderwaySince(games: ReadonlyArray<{ kickoff: StartWithPrecision | null; playStartedAt: Date | null }>, timeZone: string): Date | null {
  const starts = games.flatMap((game) => {
    if (game.playStartedAt !== null) return [game.playStartedAt.getTime()];
    if (game.kickoff === null || game.kickoff.precision === StartPrecision.DATE) return [];
    return [gameStartSpan(game.kickoff, timeZone).earliest.getTime()];
  });
  return starts.length === 0 ? null : new Date(Math.min(...starts));
}

/**
 * Whether something has been quiet `quietAfterMs` or longer at `now` (#1499, #2621): since play got
 * under way, or since its provider was last heard from when that is later. A finding the tick
 * raises on a quiet wait raises on every tick this holds, since the raise is deduplicated per
 * subject: a late or skipped tick then only delays it to the next tick, never to the next wait.
 */
export function isQuietFor(input: {
  playUnderwaySince: Date;
  lastHeardAt: Date | null;
  quietAfterMs: number;
  now: Date;
}): boolean {
  if (input.quietAfterMs <= 0) return false;
  const heardFrom = Math.max(input.playUnderwaySince.getTime(), input.lastHeardAt?.getTime() ?? 0);
  return input.now.getTime() - heardFrom >= input.quietAfterMs;
}

/**
 * Whether the tick logs that a notified provider's event in play has gone quiet (#1499): it has
 * been quiet `quietAfterMs` or longer, and this tick is the one that crosses a whole multiple of
 * `quietAfterMs`, so the log line the alarm counts comes once per quiet stretch without the tick
 * remembering anything. Findings use `isQuietFor` instead.
 */
export function isQuietWarningDue(input: {
  playUnderwaySince: Date;
  lastHeardAt: Date | null;
  quietAfterMs: number;
  now: Date;
  tickMs: number;
}): boolean {
  if (!isQuietFor(input)) return false;
  const heardFrom = Math.max(input.playUnderwaySince.getTime(), input.lastHeardAt?.getTime() ?? 0);
  return (input.now.getTime() - heardFrom) % input.quietAfterMs < input.tickMs;
}
