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
 * - GAME_NOT_STARTED_AT_KICKOFF (#3068): a synced Game still SCHEDULED past the start grace after a
 *   kickoff the feed sent with its time, until GAME_OVERDUE takes over (`gameNotStartedAtKickoffHolds`).
 *   A kickoff sent as a day only is missing its time (GAME_KICKOFF_MISSING), and never late.
 */
import { explicitOrderValues, MatchStatus, ProviderSyncFindingKind, SeasonSlotStatus, type SportEventStatus, StartPrecision, StartWatchAction, StartWatchActionOrder, StartWatchHorizon, StartWatchState } from '@poolmaster/contract';
import { DAY_MS, HOUR_MS, MINUTE_MS } from './durations';
import { gameOverdueExpectedEnd, OVERDUE_AFTER_MS } from './game-overdue';
import { isMatchDecided } from './match-status';
import { earliestStart, type StartWithPrecision } from './slot-matching';
import { isEventReleased } from './sport-event-status';

/** How long after a posted start a start still not under way is flagged: 30 minutes (#3063). */
export const START_GRACE_MS = 30 * MINUTE_MS;

/**
 * How long after a contest's earlier covered slots all completed its next slot may wait for its
 * posted start: 24 hours, since a feed posts the next round's schedule hours after the last game
 * ends (#3063 pre-review S1).
 */
const NEXT_START_GRACE_MS = DAY_MS;

/** How far ahead the start watch looks: 48 hours (#3063). */
const START_WATCH_HORIZON_MS = 2 * DAY_MS;

/**
 * How far ahead each Starting soon horizon reads (#3308): the next 2 days is the watch's own
 * horizon; the next 7 days looks a week ahead.
 */
const START_WATCH_HORIZONS_MS: Readonly<Record<StartWatchHorizon, number>> = {
  [StartWatchHorizon.NEXT_2_DAYS]: START_WATCH_HORIZON_MS,
  [StartWatchHorizon.NEXT_7_DAYS]: 7 * DAY_MS,
};

/**
 * How long a start stays on Upcoming starts after it passed: 12 hours (#3063). A row still under
 * way after that is GAME_OVERDUE's to watch; one holding a start finding stays at any age.
 */
const START_WATCH_LOOKBACK_MS = 12 * HOUR_MS;

/** How soon a start counts as within the hour: 60 minutes (#3063). */
const STARTS_SOON_MS = 60 * MINUTE_MS;

/** One of a contest's covered slots played before the slot with no start, as the due rule reads it. */
interface EarlierCoveredSlotTiming {
  status: SeasonSlotStatus;
  startsAt: Date | null;
  endsAt: Date | null;
}

/** A slot with no posted start, or one that is a day only: its window start, that day, and each covering contest's other covered slots. */
export interface SlotWithoutStartFacts {
  /** The slot's published or tentative window start (DATE_WINDOW slots); null on every other slot. */
  windowStartsAt: Date | null;
  /** The day its posted start names when that start is a day only (#3097), stored at 00:00 UTC; null when it has no start. */
  dayOnlyStart: Date | null;
  /** Each contest open or live covering the slot: its covered slots played before it, in play order (`inPlayOrder`). */
  coveringContests: ReadonlyArray<{ earlierSlots: readonly EarlierCoveredSlotTiming[] }>;
}

/**
 * The moment a slot's missing start counts as missing, or null when nothing says it is due yet.
 * A slot whose start is a day only (#3097) is due once that day is inside the start watch horizon,
 * so the finding is up two days before the day, as GAME_KICKOFF_MISSING is for a day-only Game.
 * A slot dated by window is due at its window start (`windowStartsAt`). Otherwise it is due once it
 * is a covering contest's next slot: every slot that contest plays before it (cancelled ones aside)
 * is COMPLETED, there is at least one, and the next-start grace has passed since the latest of their
 * ends. A slot played after it never matters, dated or not, and a slot behind another still to play
 * (an undated round 3 behind an undated round 2) is not next. A contest that has completed nothing
 * before the slot says nothing: no date is guessed. The earliest of these moments wins.
 */
export function slotStartDueAt(slot: SlotWithoutStartFacts): Date | null {
  const byDay = slot.dayOnlyStart === null ? [] : [slot.dayOnlyStart.getTime() - START_WATCH_HORIZON_MS];
  if (slot.windowStartsAt !== null) return new Date(Math.min(slot.windowStartsAt.getTime(), ...byDay));
  const dues = slot.coveringContests.flatMap(({ earlierSlots }) => {
    const played = earlierSlots.filter((earlier) => earlier.status !== SeasonSlotStatus.CANCELLED);
    if (played.length === 0 || played.some((earlier) => earlier.status !== SeasonSlotStatus.COMPLETED)) return [];
    const ends = played.flatMap((earlier) => (earlier.endsAt === null ? [] : [earlier.endsAt.getTime()]));
    return ends.length === 0 ? [] : [Math.max(...ends) + NEXT_START_GRACE_MS];
  });
  const all = [...byDay, ...dues];
  return all.length === 0 ? null : new Date(Math.min(...all));
}

/**
 * Whether a Game is the next to play of its Match: the Match is undecided, and the Game is the one
 * after its last completed Game (Game 1 when none has completed). A series Game further on may never
 * be needed, so its missing kickoff is not yet a problem.
 */
export function isNextGameToPlay(
  game: { gameNumber: number },
  match: { status: MatchStatus; games: ReadonlyArray<{ gameNumber: number; status: MatchStatus }> },
): boolean {
  if (isMatchDecided(match.status)) return false;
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

/**
 * The posted starts Starting soon lists at `now` (#3065, #3308): from 12 hours ago to the end of
 * the horizon asked for, the watch's own 48 hours unless the next 7 days are asked for.
 */
export function startWatchWindowOf(now: Date, horizon: StartWatchHorizon = StartWatchHorizon.NEXT_2_DAYS): { from: Date; to: Date } {
  return { from: new Date(now.getTime() - START_WATCH_LOOKBACK_MS), to: new Date(now.getTime() + START_WATCH_HORIZONS_MS[horizon]) };
}

/**
 * The kickoffs the check reads for GAME_NOT_STARTED_AT_KICKOFF at `now` (#3068): from the watch's
 * 12 hours ago, past which a Game still scheduled is GAME_OVERDUE's to watch, to the start grace ago.
 */
export function gameNotStartedWindowOf(now: Date): { from: Date; to: Date } {
  return { from: new Date(now.getTime() - START_WATCH_LOOKBACK_MS), to: new Date(now.getTime() - START_GRACE_MS) };
}

/**
 * A synced Game as the not-started rule reads it: the feed's status, its kickoff
 * (`gameKickoffWithPrecisionOf`) and when it was placed, which GAME_OVERDUE's wait reads (#3278).
 */
export interface GameNotStartedFacts {
  status: MatchStatus;
  kickoff: StartWithPrecision | null;
  placedAt: Date;
}

/**
 * Whether a Game holds GAME_NOT_STARTED_AT_KICKOFF at `now` (#3068): still SCHEDULED at least the
 * start grace after a kickoff the feed sent with its time, and not yet overdue by its league's
 * typical length (`gameOverdueExpectedEnd`; a league with none is never overdue). A day-only
 * kickoff never holds it: its time is missing, not late. It stops holding once the feed moves the
 * status or the kickoff later, or GAME_OVERDUE takes over.
 */
export function gameNotStartedAtKickoffHolds(game: GameNotStartedFacts, typicalGameMinutes: number | undefined, now: Date): boolean {
  if (game.status !== MatchStatus.SCHEDULED || game.kickoff?.precision !== StartPrecision.DATE_TIME) return false;
  if (now.getTime() - game.kickoff.at.getTime() < START_GRACE_MS) return false;
  if (typicalGameMinutes === undefined) return true;
  return gameOverdueExpectedEnd({ status: game.status, latestStart: game.kickoff.at, placedAt: game.placedAt }, typicalGameMinutes, now) === null;
}

/** A slot's or Game's start as Upcoming starts judges it. */
export interface StartWatchFacts {
  /** The posted start: a slot's `startsAt`, a Game's `gameKickoffOf`; null when there is none. */
  start: Date | null;
  /**
   * How precise the start is: a Game's as the feed sent it (#3068); null with no start. A slot keeps
   * no precision yet (#3097), so its reader passes DATE_TIME for any posted start, even one copied
   * from a date-only Game.
   */
  startPrecision: StartPrecision | null;
  /** The feed's status of the Game, or the slot's status. */
  status: MatchStatus | SeasonSlotStatus;
  /** Its event's status; null for a slot no event plays yet. */
  eventStatus: SportEventStatus | null;
}

/**
 * Where a row of Upcoming starts stands at `now` (#3065), the one rule the screen shows. The feed's
 * status decides once it has moved (LIVE, POSTPONED, CANCELLED, FINAL). A row still scheduled with
 * no posted start, or a day with no time (#3068), is START_MISSING; one whose event is not released (or not made yet) is
 * NOT_RELEASED; one whose start passed the start grace is NOT_LIVE_AFTER_START, the finding's grace,
 * so the screen and the findings agree; otherwise it is within the hour or UPCOMING.
 */
export function startWatchStateOf(row: StartWatchFacts, now: Date): StartWatchState {
  switch (row.status) {
    case MatchStatus.CANCELLED: return StartWatchState.CANCELLED;
    case MatchStatus.COMPLETED: return StartWatchState.FINAL;
    case MatchStatus.POSTPONED: return StartWatchState.POSTPONED;
    case MatchStatus.IN_PROGRESS: return StartWatchState.LIVE;
    case MatchStatus.SCHEDULED: break;
  }
  if (row.start === null || row.startPrecision !== StartPrecision.DATE_TIME) return StartWatchState.START_MISSING;
  if (row.eventStatus === null || !isEventReleased({ status: row.eventStatus })) return StartWatchState.NOT_RELEASED;
  const untilStart = row.start.getTime() - now.getTime();
  if (-untilStart >= START_GRACE_MS) return StartWatchState.NOT_LIVE_AFTER_START;
  return untilStart <= STARTS_SOON_MS ? StartWatchState.STARTS_WITHIN_HOUR : StartWatchState.UPCOMING;
}

/** The states that need a look now: no start posted, or a start passed with the feed still calling it scheduled. */
const ALARMING: ReadonlySet<StartWatchState> = new Set([StartWatchState.START_MISSING, StartWatchState.NOT_LIVE_AFTER_START]);

/** Whether a slot, or any of its Games, needs a look now (#4402): Starting soon lists those slots first. */
export function needsLookNow(slot: { watchState: StartWatchState; games: readonly { watchState: StartWatchState }[] }): boolean {
  return ALARMING.has(slot.watchState) || slot.games.some((game) => ALARMING.has(game.watchState));
}

/** The states Starting soon counts above its list, in the order it shows them: the alarms, then what is next and what is on. */
const COUNTED_STATES = [StartWatchState.NOT_LIVE_AFTER_START, StartWatchState.START_MISSING, StartWatchState.STARTS_WITHIN_HOUR, StartWatchState.LIVE] as const;

/** How many slots and Games alike are in one watch state. */
export interface StartWatchStateCount {
  watchState: StartWatchState;
  count: number;
}

/** How many of the slots and their Games are in each counted state (#4402); a state with none is left out. */
export function startWatchStateCountsOf(slots: readonly { watchState: StartWatchState; games: readonly { watchState: StartWatchState }[] }[]): StartWatchStateCount[] {
  const states = slots.flatMap((slot) => [slot.watchState, ...slot.games.map((game) => game.watchState)]);
  return COUNTED_STATES.map((watchState) => ({ watchState, count: states.filter((state) => state === watchState).length })).filter(({ count }) => count > 0);
}

/** A slot row's facts for its actions, beyond its state. */
export interface SlotWatchActionFacts extends LockAdjustFacts {
  state: StartWatchState;
  eventStatus: SportEventStatus | null;
  /** Its league's selected provider places it by date window (`placesByWindow`). */
  placedByWindow: boolean;
  /** Its league's selected provider places it by confirmed games (`placesByConfirmedGames`). */
  placedByConfirmedGames: boolean;
  /** The kinds of its open start findings. */
  openFindingKinds: readonly ProviderSyncFindingKind[];
}

/**
 * What a root admin can do from a slot row (#3065), in the actions' order. A missing start asks the
 * feed again (SYNC_SCHEDULE) and, for a slot dated by window, takes its window; a start passed with
 * the feed still scheduled asks for scores; a slot started with no Game placed asks the feed again
 * and, while its event is not released, takes its confirmed games; a slot no event plays yet asks
 * the events sync to make it. A slot an event plays takes a lock set by hand while its lock has not
 * passed (#3080). Any open start finding can be waived, and a slot with an event opens it.
 */
export function slotStartWatchActionsOf(slot: SlotWatchActionFacts): StartWatchAction[] {
  const notPlaced = slot.openFindingKinds.includes(ProviderSyncFindingKind.SLOT_GAMES_NOT_PLACED_AT_START);
  const unreleased = slot.eventStatus === null || !isEventReleased({ status: slot.eventStatus });
  const offered: Record<StartWatchAction, boolean> = {
    [StartWatchAction.SYNC_SCORES]: slot.state === StartWatchState.NOT_LIVE_AFTER_START,
    [StartWatchAction.SYNC_SCHEDULE]: slot.state === StartWatchState.START_MISSING || notPlaced || slot.eventStatus === null,
    [StartWatchAction.ENTER_KICKOFF]: false,
    [StartWatchAction.SET_SLOT_WINDOW]: slot.state === StartWatchState.START_MISSING && slot.placedByWindow,
    [StartWatchAction.CONFIRM_SLOT_GAMES]: notPlaced && unreleased && slot.placedByConfirmedGames,
    [StartWatchAction.ADJUST_LOCK]: slot.eventStatus !== null && slot.lockAdjustable,
    [StartWatchAction.WAIVE_FINDING]: slot.openFindingKinds.length > 0,
    [StartWatchAction.OPEN_EVENT]: slot.eventStatus !== null,
  };
  return explicitOrderValues(StartWatchActionOrder).filter((action) => offered[action]);
}

/** The states of a Game the feed still calls scheduled, with a kickoff: an entered one can still be corrected (#3066). */
const NOT_UNDER_WAY: ReadonlySet<StartWatchState> = new Set([
  StartWatchState.NOT_LIVE_AFTER_START,
  StartWatchState.NOT_RELEASED,
  StartWatchState.STARTS_WITHIN_HOUR,
  StartWatchState.UPCOMING,
]);

/**
 * What a root admin can do from a Game row (#3065), in the actions' order: a missing kickoff, or a
 * day with no time (#3068), asks the feed again or takes the admin's kickoff (#3066), and a kickoff
 * the admin entered can be corrected until the game is under way; a kickoff passed with the feed
 * still scheduled asks for scores, and every Game opens its event. A Game's missing kickoff is never
 * waived from here: waiving it is how an entered kickoff is held (#3066).
 */
export function gameStartWatchActionsOf(game: GameKickoffEntryFacts & LockAdjustFacts): StartWatchAction[] {
  const offered: Record<StartWatchAction, boolean> = {
    [StartWatchAction.SYNC_SCORES]: game.state === StartWatchState.NOT_LIVE_AFTER_START,
    [StartWatchAction.SYNC_SCHEDULE]: game.state === StartWatchState.START_MISSING,
    [StartWatchAction.ENTER_KICKOFF]: gameKickoffEnterable(game),
    [StartWatchAction.SET_SLOT_WINDOW]: false,
    [StartWatchAction.CONFIRM_SLOT_GAMES]: false,
    [StartWatchAction.ADJUST_LOCK]: game.lockAdjustable,
    [StartWatchAction.WAIVE_FINDING]: false,
    [StartWatchAction.OPEN_EVENT]: true,
  };
  return explicitOrderValues(StartWatchActionOrder).filter((action) => offered[action]);
}

/** Whether a root admin may set the row's lock by hand now (`adminLockAdjustRefusal`, #3080): the one rule the lock routes refuse by. */
export interface LockAdjustFacts {
  lockAdjustable: boolean;
}

/** A Game as the kickoff entry offer reads it: where it stands (`startWatchStateOf`), and whether its kickoff is a root admin's. */
export interface GameKickoffEntryFacts {
  state: StartWatchState;
  /** A standing GAME_KICKOFF override is on it (#3281). */
  kickoffEntered: boolean;
}

/**
 * Whether a root admin may enter a Game's kickoff now (#3066, #3497): the one offer rule, for the
 * Game's row on Upcoming starts and for the Findings row of the start finding that names it. A
 * Game the feed still calls scheduled with no kickoff, or a day with no time (START_MISSING), and
 * one whose kickoff the admin entered, until it is under way.
 */
export function gameKickoffEnterable(game: GameKickoffEntryFacts): boolean {
  return game.state === StartWatchState.START_MISSING || (game.kickoffEntered && NOT_UNDER_WAY.has(game.state));
}

/** A placed Game a start finding may name for its kickoff entry (#3497). */
export interface StartFindingGame {
  id: string;
  matchNumber: number;
  gameNumber: number;
  /** Its kickoff (`gameKickoffWithPrecisionOf`); null when the feed sent none. */
  kickoff: Date | null;
  /** How precise the kickoff is (#3068); null with no kickoff. */
  kickoffPrecision: StartPrecision | null;
}

/**
 * The Game a start finding's kickoff entry fills (#3497): a GAME_KICKOFF_MISSING finding's own
 * Game, and a START_TIME_MISSING slot's start Game: its earliest kickoff by the rule a slot's start
 * is taken by (`earliestStart`, a timed kickoff winning a tie), then Match and Game number, an
 * undated Game only when none has a kickoff. Null with none placed: a slot with no Game to fill
 * takes the slot start override instead (#3498). Whether that Game can be filled now is
 * `gameKickoffEnterable`'s.
 */
export function kickoffGameOfStartFinding<T extends StartFindingGame>(games: readonly T[]): T | null {
  const dated = games.flatMap((game) => (game.kickoff === null || game.kickoffPrecision === null ? [] : [{ game, start: { at: game.kickoff, precision: game.kickoffPrecision } }]));
  const first = dated.length === 0 ? null : earliestStart(dated.map(({ start }) => start));
  const candidates = first === null
    ? games
    : dated.filter(({ start }) => start.at.getTime() === first.at.getTime() && start.precision === first.precision).map(({ game }) => game);
  return [...candidates].sort((left, right) => left.matchNumber - right.matchNumber || left.gameNumber - right.gameNumber)[0] ?? null;
}

/** Why a root admin may not enter a Season slot's start now (#3498). */
export const SlotStartEntryRefusal = {
  /** A test slot made by hand: its dates are a root admin's own, set with the slot (`isSlotDatedByHand`). One loaded as documents is fed, and is refused or offered as any fed slot (#3706). */
  TEST_SLOT: 'TEST_SLOT',
  /** A Game is placed on the slot: its start follows its Games, and a Game's kickoff is entered instead (#3497). */
  GAMES_PLACED: 'GAMES_PLACED',
  /** The slot is under way, finished or cancelled: its start is what it was. */
  NOT_SCHEDULED: 'NOT_SCHEDULED',
  /** The feed sent the slot's start with its time: it is the feed's. */
  FED: 'FED',
} as const;
export type SlotStartEntryRefusal = (typeof SlotStartEntryRefusal)[keyof typeof SlotStartEntryRefusal];

/** A Season slot as the start entry offer reads it (#3498). */
export interface SlotStartEntryFacts {
  /** Its dates are a root admin's, set with the slot: a test slot no provider feeds the start of (`isSlotDatedByHand`, #3706). */
  datedByHand: boolean;
  status: SeasonSlotStatus;
  /** Whether a Game of the slot's event is placed on it. */
  hasPlacedGames: boolean;
  /** Its start now, with its precision; null with none. */
  start: StartWithPrecision | null;
  /** A standing SEASON_SLOT_START fill is on it: the start is a root admin's. */
  startEntered: boolean;
}

/**
 * Whether a root admin may enter a Season slot's start now (#3498), and if not why: the one offer
 * rule, for the entry itself and for the Findings row of the start finding that names the slot. A
 * scheduled slot not dated by hand (a test slot loaded as documents is fed, as any fed slot, #3706) with no Game placed, whose start is missing or a day only,
 * or is a root admin's entry that can still be corrected. A slot with a Game takes the Game's
 * kickoff entry instead, so the two never date one slot differently.
 */
export function slotStartEntryRefusalOf(slot: SlotStartEntryFacts): SlotStartEntryRefusal | null {
  if (slot.datedByHand) return SlotStartEntryRefusal.TEST_SLOT;
  if (slot.hasPlacedGames) return SlotStartEntryRefusal.GAMES_PLACED;
  if (slot.status !== SeasonSlotStatus.SCHEDULED) return SlotStartEntryRefusal.NOT_SCHEDULED;
  if (slot.start?.precision === StartPrecision.DATE_TIME && !slot.startEntered) return SlotStartEntryRefusal.FED;
  return null;
}
