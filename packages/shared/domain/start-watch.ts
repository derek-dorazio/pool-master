/**
 * When a start is missing or late (#3063, #3064): the rules the provider findings check applies to
 * the slots and Games a contest open or live covers, before their picks lock. Each finding resolves
 * on its own once the feed catches up. Every wait is the same for every sport and league.
 *
 * - START_TIME_MISSING: a covered slot with no posted start once its start is due (`slotStartDueAt`).
 * - GAME_KICKOFF_MISSING: a placed Game with no kickoff that is the next to play of its undecided
 *   Match (`isNextGameToPlay`), in a slot starting within the watch horizon or already started.
 * - SLOT_GAMES_NOT_PLACED_AT_START: a covered slot whose posted start passed the start grace with no
 *   Game placed in it, until SLOT_HAS_NO_GAMES takes over after its end (`slotGamesNotPlacedHolds`).
 */
import { MatchStatus, SeasonSlotStatus } from './enums';
import { OVERDUE_AFTER_MS } from './game-overdue';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** How long after a posted start a start still not under way is flagged: 30 minutes (#3063). */
export const START_GRACE_MS = 30 * MINUTE_MS;

/**
 * How long after a contest's earlier covered slots all completed its next slot may wait for its
 * posted start: 24 hours, since a feed posts the next round's schedule hours after the last game
 * ends (#3063 pre-review S1).
 */
const NEXT_START_GRACE_MS = 24 * HOUR_MS;

/** How far ahead the start watch looks: 48 hours (#3063). */
const START_WATCH_HORIZON_MS = 48 * HOUR_MS;

/** One of a contest's covered slots played before the slot with no start, as the due rule reads it. */
interface EarlierCoveredSlotTiming {
  status: SeasonSlotStatus;
  startsAt: Date | null;
  endsAt: Date | null;
}

/** A slot with no posted start: its window start, and each covering contest's other covered slots. */
export interface SlotWithoutStartFacts {
  /** The slot's published or tentative window start (DATE_WINDOW slots); null on every other slot. */
  windowStartsAt: Date | null;
  /** Each contest open or live covering the slot: its covered slots played before it, in play order (`inPlayOrder`). */
  coveringContests: ReadonlyArray<{ earlierSlots: readonly EarlierCoveredSlotTiming[] }>;
}

/**
 * The moment a slot's missing start counts as missing, or null when nothing says it is due yet.
 * A slot dated by window is due at its window start. Otherwise it is due once it is a covering
 * contest's next slot: every slot that contest plays before it (cancelled ones aside) is COMPLETED,
 * there is at least one, and the next-start grace has passed since the latest of their ends. A
 * slot played after it never matters, dated or not, and a slot behind another still to play (an
 * undated round 3 behind an undated round 2) is not next. A contest that has completed nothing
 * before the slot says nothing: no date is guessed. The earliest moment over the contests wins.
 */
export function slotStartDueAt(slot: SlotWithoutStartFacts): Date | null {
  if (slot.windowStartsAt !== null) return slot.windowStartsAt;
  const dues = slot.coveringContests.flatMap(({ earlierSlots }) => {
    const played = earlierSlots.filter((earlier) => earlier.status !== SeasonSlotStatus.CANCELLED);
    if (played.length === 0 || played.some((earlier) => earlier.status !== SeasonSlotStatus.COMPLETED)) return [];
    const ends = played.flatMap((earlier) => (earlier.endsAt === null ? [] : [earlier.endsAt.getTime()]));
    return ends.length === 0 ? [] : [Math.max(...ends) + NEXT_START_GRACE_MS];
  });
  return dues.length === 0 ? null : new Date(Math.min(...dues));
}

/** The Match statuses that have decided it, after which no Game of it is still to play. */
const DECIDED_MATCH_STATUSES: readonly MatchStatus[] = [MatchStatus.COMPLETED, MatchStatus.CANCELLED];

/**
 * Whether a Game is the next to play of its Match: the Match is undecided, and the Game is the one
 * after its last completed Game (Game 1 when none has completed). A series Game further on may never
 * be needed, so its missing kickoff is not yet a problem.
 */
export function isNextGameToPlay(
  game: { gameNumber: number },
  match: { status: MatchStatus; games: ReadonlyArray<{ gameNumber: number; status: MatchStatus }> },
): boolean {
  if (DECIDED_MATCH_STATUSES.includes(match.status)) return false;
  const completed = match.games.filter((other) => other.status === MatchStatus.COMPLETED).map((other) => other.gameNumber);
  return game.gameNumber === (completed.length === 0 ? 0 : Math.max(...completed)) + 1;
}

/** The latest posted start a slot may have for a Game of it with no kickoff to be watched now: within the horizon. */
export function startWatchHorizonEnd(now: Date): Date {
  return new Date(now.getTime() + START_WATCH_HORIZON_MS);
}

/**
 * Whether a covered slot with no Game placed holds SLOT_GAMES_NOT_PLACED_AT_START at `now`: its
 * posted start has passed, and SLOT_HAS_NO_GAMES has not taken over (it does an overdue wait after
 * the slot's end), so one problem holds one finding. Raised once the start grace has passed.
 */
export function slotGamesNotPlacedHolds(slot: { startsAt: Date; endsAt: Date }, now: Date): boolean {
  return slot.startsAt.getTime() < now.getTime() && now.getTime() - slot.endsAt.getTime() < OVERDUE_AFTER_MS;
}
