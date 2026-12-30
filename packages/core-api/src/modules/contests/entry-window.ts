/**
 * When a contest's entries and picks can change, and when its picks are revealed: the rules
 * behind entering, renaming, leaving, picking and submitting (ContestService and SelectionService
 * both ask them).
 *
 * A contest covers one or more events (#713), and each event is its own small workflow: its picks
 * open while the contest takes them and close at the lock of the slots the contest covers on that
 * event (#3078): Poolmaster's own `locksAt`, seeded from the first Game's start and frozen once it
 * passes (`LockTimeService`, epic #3074). No feed status and no start time is read here: a game
 * the feed calls under way before the lock leaves picks open, a game postponed after the lock
 * leaves them closed, and a slot with no lock yet takes no entries or picks.
 *
 * Joining, leaving and renaming are the contest's: only while it is OPEN (#117) and before its
 * first event starts, so nobody joins a contest already being played (design Q5.6).
 *
 * A squares contest (#711) closes at its one Game's own lock. `ContestCutoff` says which, and `cutoffTiming` gives every check below the timing
 * it runs on, so the checks themselves stay the same for every contest.
 *
 * A random draw closes entries early (#601): once it has dealt, nobody may enter, leave or
 * change an entry, or the deal would no longer be the one every entry was given.
 */
import { compareByEnumOrder, SlotPicksRefusal, SlotPicksRefusalOrder, ContestStatus, MatchFormat, MatchStatus, SeasonSlotStatus, ContestType, SportEventStatus, hasSportEventStarted, isSportEventStatusFinished, ACTIVE_LEAGUE_CONTEST_STATUSES, NOT_OVER_SEASON_SLOT_STATUSES, contestRoundCoverage, entryOnlySlotOf, isLocked, entrySlotScope, picksSlotBySlot, PickWindowScope, type ContestRoundCoverage, type SportEventRoundMatchStructure, type Contest, type ContestCoveredSlot, type ContestRules, type ContestRulesInput, type ContestSquaresGame, type SportEventRoundMatchGame, type SportEventSlotDefinition } from '@poolmaster/shared/domain';
import type { GameLock, GameTimes } from '@poolmaster/shared/db';
import { isLeagueReadOnly } from '../leagues/league-read-only';

/**
 * The timing a check runs on: an event's, or a contest's window on it. A window has no start yet
 * (null) on a later slot the sync has not scheduled, such as a playoff round waiting on the one
 * before it (#2013): it is still to start until its status moves.
 */
export type EventTiming = { status: SportEventStatus; startDate: Date | null };
/** A match as its picks lock: at its Game 1's lock (#3078). */
type MatchLock = { games: readonly Pick<SportEventRoundMatchGame, 'gameNumber' | 'locksAt'>[] };

/**
 * Where a contest's window on an event closes (#721): at the first Game of the slots it covers on
 * that event (#2013), as for every contest, or at one Game's kickoff, for a squares contest on that
 * Game (#711). Entries, picks and the tiebreaker close, picks are revealed and the contest goes live
 * at this point.
 */
export const ContestCutoffKind = {
  FIRST_COVERED_GAME: 'FIRST_COVERED_GAME',
  GAME_START: 'GAME_START',
} as const;
export type ContestCutoffKind = (typeof ContestCutoffKind)[keyof typeof ContestCutoffKind];

/** A Season slot a contest covers, as its window reads it: its event, its status, and its lock. */
export type CoveredSlotTiming = Pick<ContestCoveredSlot, 'seasonSlotId' | 'sportEventId' | 'status' | 'locksAt'>;

export type ContestCutoff =
  | { kind: typeof ContestCutoffKind.FIRST_COVERED_GAME; coveredSlots: readonly CoveredSlotTiming[] }
  | { kind: typeof ContestCutoffKind.GAME_START; sportEventRoundMatchGameId: string };

/**
 * A contest's cutoff, from its rules, its covered slots and, for squares, its Game: a squares
 * contest closes at its Game's kickoff, every other contest at the first Game of the slots it
 * covers. A contest not made yet covers no slot so far, so its window is its events' own.
 */
export function contestCutoff(
  rules: Pick<ContestRulesInput, 'contestType'> | undefined,
  contest: { squaresGame: Pick<ContestSquaresGame, 'sportEventRoundMatchGameId'> | undefined; coveredSlots: readonly CoveredSlotTiming[] },
): ContestCutoff {
  if (rules?.contestType === ContestType.SQUARES && contest.squaresGame !== undefined) {
    return { kind: ContestCutoffKind.GAME_START, sportEventRoundMatchGameId: contest.squaresGame.sportEventRoundMatchGameId };
  }
  return { kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots: contest.coveredSlots };
}

/**
 * The timing a contest's window runs on for one event, in the shape every check below reads: its
 * start date is the lock (#3078).
 * - At its first covered Game: the earliest lock of the slots it covers on the event, a cancelled
 *   slot left out. A later slot of an event under way is still to start, so a contest on it still
 *   takes entries and picks until its own lock. A covered slot with no lock gives the window none,
 *   and a window with no lock takes no entries or picks (`hasWindowLock`). With no covered slot on
 *   the event (a contest not made yet), the event's own timing.
 * - At a Game's lock: that Game's, when it is one of the event's; else the event's own timing.
 * A finished event is finished for every cutoff.
 */
export function cutoffTiming(
  cutoff: ContestCutoff,
  sportEvent: EventTiming & { id: string },
  /** The locks of the Games the cutoffs asked about close at (`readCutoffLocks`), any event's: read only for a cutoff at one Game. */
  locks: readonly GameLock[],
): EventTiming {
  if (isSportEventStatusFinished(sportEvent.status)) {
    return sportEvent;
  }
  switch (cutoff.kind) {
    case ContestCutoffKind.FIRST_COVERED_GAME: {
      if (!cutoff.coveredSlots.some((slot) => slot.sportEventId === sportEvent.id)) {
        return sportEvent;
      }
      return { status: stillToStart(sportEvent.status), startDate: cutoffLock(cutoff, sportEvent, locks) };
    }
    case ContestCutoffKind.GAME_START: {
      if (cutoffGameLock(cutoff.sportEventRoundMatchGameId, sportEvent.id, locks) === undefined) {
        return sportEvent;
      }
      return { status: stillToStart(sportEvent.status), startDate: cutoffLock(cutoff, sportEvent, locks) };
    }
  }
}

/** The lock of the Game a cutoff closes at, when it is one of the event's. */
function cutoffGameLock(gameId: string, sportEventId: string, locks: readonly GameLock[]): GameLock | undefined {
  return locks.find((lock) => lock.id === gameId && lock.sportEventId === sportEventId);
}

/**
 * When a contest's window on an event locks (#3078, #4095), whatever the event's own status: the
 * earliest lock of the slots it covers there, a cancelled slot left out, or for squares its Game's
 * lock. Null while it has none; the event's own start when it covers none of the event yet.
 * `cutoffTiming` closes the window at it, and the contest's `locksAt` is it, on the contest read
 * and the status check alike.
 */
export function cutoffLock(
  cutoff: ContestCutoff,
  sportEvent: Pick<EventTiming, 'startDate'> & { id: string },
  locks: readonly GameLock[],
): Date | null {
  switch (cutoff.kind) {
    case ContestCutoffKind.FIRST_COVERED_GAME: {
      const covered = cutoff.coveredSlots.filter((slot) => slot.sportEventId === sportEvent.id);
      if (covered.length === 0) return sportEvent.startDate;
      const slotLocks = covered.flatMap((slot) => (slot.status === SeasonSlotStatus.CANCELLED || slot.locksAt === null ? [] : [slot.locksAt.getTime()]));
      return slotLocks.length === 0 ? null : new Date(Math.min(...slotLocks));
    }
    case ContestCutoffKind.GAME_START: {
      const game = cutoffGameLock(cutoff.sportEventRoundMatchGameId, sportEvent.id, locks);
      return game === undefined ? sportEvent.startDate : game.locksAt;
    }
  }
}

/**
 * When a contest's window on an event really starts (#3079), as the feed has it, apart from its
 * lock: the earliest start of the slots it covers on the event (a cancelled slot left out), or for
 * squares its Game's kickoff (`EventGamesReads.gameTimes`). It is shown as "First game …" beside the lock and
 * decides nothing. With no covered slot on the event (a contest not made yet), the event's own
 * start. Null while none is placed.
 */
export function cutoffFirstStart(
  cutoff: ContestCutoff,
  coveredSlots: readonly Pick<ContestCoveredSlot, 'sportEventId' | 'status' | 'startsAt'>[],
  sportEvent: Pick<EventTiming, 'startDate'> & { id: string },
  gameTimes: readonly GameTimes[],
): Date | null {
  switch (cutoff.kind) {
    case ContestCutoffKind.FIRST_COVERED_GAME: {
      const covered = coveredSlots.filter((slot) => slot.sportEventId === sportEvent.id);
      if (covered.length === 0) return sportEvent.startDate;
      const starts = covered.flatMap((slot) => (slot.status === SeasonSlotStatus.CANCELLED || slot.startsAt === null ? [] : [slot.startsAt.getTime()]));
      return starts.length === 0 ? null : new Date(Math.min(...starts));
    }
    case ContestCutoffKind.GAME_START:
      return gameTimes.find((game) => game.id === cutoff.sportEventRoundMatchGameId && game.sportEventId === sportEvent.id)?.startsAt ?? null;
  }
}

/** The Games a contest's entries closed at (#3440): a squares contest's own Game, or those of the slots it closed at whose lock is the contest's. */
export type ContestOpeningGames =
  | { kind: typeof ContestCutoffKind.FIRST_COVERED_GAME; sportEventId: string; seasonSlotIds: string[]; locksAt: Date }
  | { kind: typeof ContestCutoffKind.GAME_START; sportEventRoundMatchGameId: string };

/**
 * The Games a contest closed at on its first event (#3440), whose feed status is shown beside
 * "Entries closed", or null when there is nothing to ask: its lock has not passed, or the slot it
 * closed at is over or called off, so a season contest stops naming its first week's game. The
 * slots are those of the event still to finish that hold the contest's own lock, given with them.
 *
 * Don't use for: whether entries or picks are closed (`areContestEntriesOpen`, `slotPicksRefusal`):
 * the feed's status never decides it.
 */
export function contestOpeningGames(cutoff: ContestCutoff, coveredSlots: readonly CoveredSlotTiming[], sportEventId: string, locksAt: Date | null, now: Date): ContestOpeningGames | null {
  if (locksAt === null || !isLocked({ locksAt }, now)) return null;
  const unfinished = coveredSlots.filter((slot) => slot.sportEventId === sportEventId && NOT_OVER_SEASON_SLOT_STATUSES.includes(slot.status));
  switch (cutoff.kind) {
    case ContestCutoffKind.FIRST_COVERED_GAME: {
      const seasonSlotIds = unfinished.filter((slot) => slot.locksAt?.getTime() === locksAt.getTime()).map((slot) => slot.seasonSlotId);
      return seasonSlotIds.length === 0 ? null : { kind: cutoff.kind, sportEventId, seasonSlotIds, locksAt };
    }
    case ContestCutoffKind.GAME_START:
      return unfinished.length === 0 ? null : { kind: cutoff.kind, sportEventRoundMatchGameId: cutoff.sportEventRoundMatchGameId };
  }
}

/** Whether a window has its lock (#3078): one with none, a slot not yet dated or windowed, takes no entries or picks. */
function hasWindowLock(window: EventTiming): boolean {
  return window.startDate !== null;
}

/**
 * A contest's window on one of its events (#2615): the timing every pick, entry and reveal check
 * of the contest reads for that event. It runs on the slots the contest covers there (a play-in
 * under way does not close a contest on the round after it), or for squares on its Game, whose
 * lock is among `locks` (`readCutoffLocks`).
 */
export function contestEventWindow(
  contest: Parameters<typeof contestCutoff>[1],
  rules: ContestRules | undefined,
  sportEvent: EventTiming & { id: string },
  locks: readonly GameLock[],
): EventTiming {
  return cutoffTiming(contestCutoff(rules, contest), sportEvent, locks);
}

/**
 * One pick window of a contest on one of its events (#3440): what a member enters or picks by one
 * closing time. A contest picked slot by slot (18.A0) has one per covered slot, its week; any other
 * contest one per event. `window.startDate` is when it closes: the lock (#3078).
 */
export interface ContestPickWindow<Event extends EventTiming & { id: string }> {
  sportEvent: Event;
  /** The entry slot that holds an entry's picks for the window. */
  entrySlotId: string | null;
  /** The covered slot the window is, for a contest picked slot by slot; null for a window on the whole event. */
  contestSeasonSlotId: string | null;
  /** That covered slot, as the contest covers it (its name for an email); null for a window on the whole event. */
  coveredSlot: ContestCoveredSlot | null;
  coverage: ContestRoundCoverage;
  cutoff: ContestCutoff;
  window: EventTiming;
}

/**
 * Every pick window of a contest on `sportEvents` (#3440): the one owner the entry reminders, the
 * lock-moved notice and its job read. `locks` holds the lock of the Game a
 * squares contest closes at (`readCutoffLocks`); every other contest closes at its slots' own locks.
 */
export function contestPickWindows<Event extends EventTiming & { id: string }>(
  contest: Pick<Contest, 'contestType' | 'coveredSlots' | 'coveredSlotDefinitionIds' | 'squaresGame'>,
  rules: ContestRules | undefined,
  sportEvents: readonly Event[],
  locks: readonly GameLock[],
): Array<ContestPickWindow<Event>> {
  const cutoff = contestCutoff(rules, contest);
  const eventsById = new Map(sportEvents.map((sportEvent) => [sportEvent.id, sportEvent]));
  const scopes = picksSlotBySlot(contest)
    ? contest.coveredSlots.flatMap((slot) => {
      const scope = entrySlotScope(contest, slot.contestSeasonSlotId);
      const sportEvent = scope === null ? undefined : eventsById.get(scope.sportEventId);
      return scope === null || sportEvent === undefined ? [] : [{
        sportEvent,
        entrySlotId: slot.contestSeasonSlotId,
        contestSeasonSlotId: slot.contestSeasonSlotId,
        coveredSlot: slot,
        coverage: scope.coverage,
        cutoff: contestCutoff(rules, { ...contest, coveredSlots: scope.coveredSlots }),
      }];
    })
    : sportEvents.map((sportEvent) => ({ sportEvent, entrySlotId: entryOnlySlotOf(contest), contestSeasonSlotId: null, coveredSlot: null, coverage: contestRoundCoverage(contest), cutoff }));
  return scopes.map((scope) => ({
    ...scope,
    window: cutoffTiming(scope.cutoff, scope.sportEvent, locks),
  }));
}

/** The status of a window still to start on an event: scheduled while the event is under way with its other games, else the event's own (postponed, say). */
function stillToStart(status: SportEventStatus): SportEventStatus {
  return status === SportEventStatus.IN_PROGRESS ? SportEventStatus.SCHEDULED : status;
}

/**
 * Whether a field contest starting at the slot waits for the games before it (#2015): the event
 * plays matches and the slot is not its first, so earlier slots' games feed its teams. A contest
 * starting at the event's first slot, or on an event played as one field, has no game to wait for,
 * so nothing is read for it.
 */
export function slotWaitsForFeedingGames(
  event: { playsMatches: boolean; slotDefinitionIds: readonly string[] },
  slotDefinitionId: string,
): boolean {
  return event.playsMatches && event.slotDefinitionIds.indexOf(slotDefinitionId) > 0;
}

/**
 * Whether every team of a Season slot is known (#2015): no side of the slot's games, cancelled ones
 * left out, still waits for the game feeding it. A contest picking from the field (tiered, budget,
 * sweepstakes) waits for it before it opens, since its field is the slot's teams; brackets and
 * pick'em pick sides, which can be "winner of". A slot with no game yet has nothing to decide.
 */
export function isSlotFieldDecided(
  matches: readonly (Pick<SportEventRoundMatchStructure, 'status' | 'sides'> & { slot: Pick<SportEventRoundMatchStructure['slot'], 'seasonSlotId'> })[],
  seasonSlotId: string,
): boolean {
  return matches.every((match) => match.slot.seasonSlotId !== seasonSlotId
    || match.status === MatchStatus.CANCELLED
    || match.sides.every((side) => side.sportEventParticipantId !== null));
}

/**
 * When an engine's picks close, and are revealed (#716): at its event's start (every roster pick,
 * and a bracket filled in before it starts), or at each game's own kickoff (weekly pick'em).
 */
export const PickWindow = {
  UNTIL_EVENT_START: 'UNTIL_EVENT_START',
  UNTIL_MATCH_START: 'UNTIL_MATCH_START',
} as const;
export type PickWindow = (typeof PickWindow)[keyof typeof PickWindow];

/** Contest statuses whose events take picks: OPEN, and ACTIVE while a later event is still to start. */
const PICKING_STATUSES = ACTIVE_LEAGUE_CONTEST_STATUSES;

/** Whether the contest's league is inactive, so it takes no entries or pick changes (#2692, `isLeagueReadOnly`). */
function isContestLeagueReadOnly(contest: Pick<Contest, 'leagueStatus'>): boolean {
  return isLeagueReadOnly({ status: contest.leagueStatus });
}

/** Whether entries can be created, renamed or left: the contest is OPEN, undrawn, and every event's window has its lock and it has not passed. */
export function areContestEntriesOpen(
  contest: Pick<Contest, 'status' | 'drawnAt' | 'leagueStatus'>,
  sportEvents: readonly EventTiming[],
  now: Date,
): boolean {
  if (contest.status !== ContestStatus.OPEN || contest.drawnAt !== undefined || isContestLeagueReadOnly(contest)) {
    return false;
  }
  return sportEvents.every((sportEvent) => hasWindowLock(sportEvent) && !hasSportEventStarted(sportEvent, now));
}

/** Whether one event's picks can change, and its lineup be submitted: the contest takes picks, is undrawn, and the window has its lock and it has not passed. */
export function areEventPicksOpen(
  contest: Pick<Contest, 'status' | 'drawnAt' | 'leagueStatus'>,
  sportEvent: EventTiming,
  now: Date,
): boolean {
  return slotPicksRefusal(contest, sportEvent, { pickWindow: PickWindow.UNTIL_EVENT_START }, null, now) === null;
}

/**
 * When one window's picks are visible to everyone in the league, not only their owners, and
 * whether they are now (#3706): the one reveal rule, which every board, entry read and pick read
 * asks.
 *
 * pool-master-dxd.13: picks are hidden from non-owners while the contest takes entries (DRAFT or
 * OPEN). Once it is live, each window's picks are revealed at its lock (#3078, the concepts page's
 * "a slot's picks are visible to the league once it locks"), slot by slot, so week 7's picks stay
 * hidden while week 6 is played. The lock decides it, never the event's start or status: a lock
 * ahead of the start (the profile's lead, a root admin's earlier lock, a day-only start) reveals
 * at the lock, as the contest goes live. A finished event and a completed contest show everything.
 * A random draw is public from the moment it is dealt (#601): nobody chose those picks, so there
 * is nothing to hide.
 *
 * `revealsAt` is when a window still hidden is revealed: its lock, so a board kept until then is
 * still right (`validUntil`). Null once revealed, and while the window has no lock yet.
 */
export type PicksReveal = { revealed: boolean; revealsAt: Date | null };

export function picksRevealOf(
  contest: Pick<Contest, 'status' | 'drawnAt'>,
  window: EventTiming,
  now: Date,
): PicksReveal {
  if (contest.drawnAt !== undefined || contest.status === ContestStatus.COMPLETED || isSportEventStatusFinished(window.status)) {
    return { revealed: true, revealsAt: null };
  }
  // The window's start date is its lock (`cutoffTiming`).
  const lock = { locksAt: window.startDate };
  const live = contest.status !== ContestStatus.DRAFT && contest.status !== ContestStatus.OPEN;
  return live && isLocked(lock, now) ? { revealed: true, revealsAt: null } : { revealed: false, revealsAt: lock.locksAt };
}

/** Whether one window's picks are visible to everyone in the league now (`picksRevealOf`). */
export function areEventPicksRevealed(
  contest: Pick<Contest, 'status' | 'drawnAt'>,
  window: EventTiming,
  now: Date,
): boolean {
  return picksRevealOf(contest, window, now).revealed;
}

/** A match's lock: its Game 1's (#3078); null while it has none, a later round's game not yet timed. */
function matchLocksAt(match: MatchLock): Date | null {
  return match.games.find((game) => game.gameNumber === 1)?.locksAt ?? null;
}

/** Whether a match's picks have locked: its Game 1's lock has passed. Its feed status is not read. */
function isMatchLocked(match: MatchLock, now: Date): boolean {
  const locksAt = matchLocksAt(match);
  return locksAt !== null && locksAt.getTime() <= now.getTime();
}

/**
 * When a pick on one game locks (#3079), by the rule `areMatchPicksOpen` applies: the window's
 * lock under a whole-event window, else the match's own Game 1 lock. Null while it has none, so a
 * screen says it opens once the game time is set. Shown as "Locks …" on the game's row.
 */
export function matchPickLocksAt(pickWindow: PickWindow, sportEvent: EventTiming, match: MatchLock): Date | null {
  switch (pickWindow) {
    case PickWindow.UNTIL_EVENT_START:
      return sportEvent.startDate;
    case PickWindow.UNTIL_MATCH_START:
      return matchLocksAt(match);
  }
}

/**
 * Whether a pick on one game can change (#716), under the engine's pick window: until the event's
 * window locks, or until that game's own lock while the contest takes picks and the event is not
 * over. A game with no lock yet (a later round's game not yet timed) takes no pick (#3078).
 */
export function areMatchPicksOpen(
  pickWindow: PickWindow,
  contest: Pick<Contest, 'status' | 'drawnAt' | 'leagueStatus'>,
  sportEvent: EventTiming,
  match: MatchLock,
  now: Date,
): boolean {
  switch (pickWindow) {
    case PickWindow.UNTIL_EVENT_START:
      return areEventPicksOpen(contest, sportEvent, now);
    case PickWindow.UNTIL_MATCH_START:
      if (!PICKING_STATUSES.includes(contest.status) || contest.drawnAt !== undefined || isContestLeagueReadOnly(contest)) {
        return false;
      }
      return !isSportEventStatusFinished(sportEvent.status) && matchLocksAt(match) !== null && !isMatchLocked(match, now);
  }
}

/** When a slot's picks close, by the engine's pick window: all together at the window's lock, or each at its own game's, so the last game's closes the slot. */
export type SlotPicksClose =
  | { pickWindow: typeof PickWindow.UNTIL_EVENT_START }
  | { pickWindow: typeof PickWindow.UNTIL_MATCH_START; gameToLock: boolean };

/** One entry on the slot, as the viewer asking about it stands to it. */
export interface SlotPicksEntry {
  /** Whether the entry is the viewer's own team's. */
  own: boolean;
  /** Whether it is submitted for the slot. */
  submitted: boolean;
  /** Whether it went out in an earlier slot; false outside a contest that puts entries out. */
  out: boolean;
  /** Whether its one pick of the slot is on a game that has locked; false in a contest that takes a pick on every game. */
  onlyPickLocked: boolean;
}

/**
 * Why a viewer may not change an entry's picks on one covered slot now, or null when they may
 * (#4110): the one answer the roster and game pick saves refuse by, and every read gives. It reads
 * nothing: each fact comes from its owner. `entry` null asks of the slot alone, whoever's entry it is.
 *
 * Don't use for: whether others may see the picks (`picksRevealOf`); whether the contest takes new
 * entries, or lets one be renamed or withdrawn (`areContestEntriesOpen`); one game's pick, which
 * locks at its own game (`areMatchPicksOpen`).
 */
export function slotPicksRefusal(
  contest: Pick<Contest, 'status' | 'drawnAt' | 'leagueStatus'>,
  window: EventTiming,
  close: SlotPicksClose,
  entry: SlotPicksEntry | null,
  now: Date,
): SlotPicksRefusal | null {
  if (entry?.own === false) return SlotPicksRefusal.NOT_OWN_ENTRY;
  if (isContestLeagueReadOnly(contest)) return SlotPicksRefusal.LEAGUE_READ_ONLY;
  if (!PICKING_STATUSES.includes(contest.status)) return SlotPicksRefusal.CONTEST_NOT_PICKING;
  if (contest.drawnAt !== undefined) return SlotPicksRefusal.DRAWN;
  if (entry?.out === true) return SlotPicksRefusal.ENTRY_OUT;
  if (entry?.submitted === false && hasSportEventStarted(window, now)) return SlotPicksRefusal.NOT_SUBMITTED_IN_TIME;
  return slotPicksClosed(window, close, now) ?? (entry?.onlyPickLocked === true ? SlotPicksRefusal.PICK_LOCKED : null);
}

/**
 * `slotPicksRefusal` over every window the slot is picked on (a lineup's, one for each event of its
 * contest): null while the picks on one of them can change, else the reason first in
 * `SlotPicksRefusalOrder`, so a slot with an event still to get its lock says so before one that has
 * locked. A slot no event plays yet has no window, and so no lock.
 */
export function slotPicksRefusalOverWindows(
  contest: Parameters<typeof slotPicksRefusal>[0],
  windows: readonly EventTiming[],
  close: SlotPicksClose,
  entry: SlotPicksEntry,
  now: Date,
): SlotPicksRefusal | null {
  const asked: readonly EventTiming[] = windows.length === 0 ? [{ status: SportEventStatus.SCHEDULED, startDate: null }] : windows;
  const refusals = asked.map((window) => slotPicksRefusal(contest, window, close, entry, now));
  const inOrder = compareByEnumOrder(SlotPicksRefusalOrder);
  return refusals.reduce((first, refusal) => (first === null || refusal === null ? null : inOrder(refusal, first) < 0 ? refusal : first));
}

/**
 * Whether the slot's own lock closes its picks now, whoever's they are, or null while one can still
 * change: the lock clause of `slotPicksRefusal`, and what "picking is over" asks of each slot.
 *
 * Don't use for: whether an entry's picks can change, which its contest and entry decide too
 * (`slotPicksRefusal`).
 */
export function slotPicksClosed(window: EventTiming, close: SlotPicksClose, now: Date): typeof SlotPicksRefusal.LOCKED | typeof SlotPicksRefusal.NO_LOCK_YET | null {
  const windowStarted = hasSportEventStarted(window, now);
  switch (close.pickWindow) {
    case PickWindow.UNTIL_EVENT_START:
      if (windowStarted) return SlotPicksRefusal.LOCKED;
      return hasWindowLock(window) ? null : SlotPicksRefusal.NO_LOCK_YET;
    case PickWindow.UNTIL_MATCH_START:
      if (isSportEventStatusFinished(window.status)) return SlotPicksRefusal.LOCKED;
      if (close.gameToLock) return null;
      // No game of it is still to lock: its games are not timed yet, or its lock has passed and so have theirs.
      return windowStarted ? SlotPicksRefusal.LOCKED : SlotPicksRefusal.NO_LOCK_YET;
  }
}

/** Whether a game of these is still to lock at `now`; one with no lock yet is not (#3078). */
export function hasGameToLock(matches: readonly MatchLock[], now: Date): boolean {
  return matches.some((match) => matchLocksAt(match) !== null && !isMatchLocked(match, now));
}

/**
 * An entry's one pick of a slot once its game has locked, so it can no longer change (#4110), or
 * null while it can: `SlotPicksEntry.onlyPickLocked` for a contest that takes one pick a slot
 * (survivor). `games` are the slot's games as `contestPickedGames` gives them, so a pick on a
 * cancelled, postponed or moved game holds no lock and the entry picks again, voided yet or not.
 * `picks` are the entry's standing picks of the slot.
 *
 * Don't use for: one game's pick (`areMatchPicksOpen`), or a contest that takes a pick on every game.
 */
export function lockedOnlyPick<Picked extends { sportEventRoundMatchId: string }>(
  contest: Pick<Contest, 'status' | 'drawnAt' | 'leagueStatus'>,
  window: EventTiming,
  games: readonly (MatchLock & { id: string })[],
  picks: readonly Picked[],
  now: Date,
): Picked | null {
  const locked = new Set(games.filter((game) => !areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, contest, window, game, now)).map((game) => game.id));
  return picks.find((pick) => locked.has(pick.sportEventRoundMatchId)) ?? null;
}

/**
 * Whether a pick on one game is visible to everyone in the league (#716). Under a game-by-game
 * window each pick is revealed at its own game's kickoff, so a Thursday pick shows while the
 * Sunday picks stay hidden; otherwise the event's picks are revealed together.
 */
export function areMatchPicksRevealed(
  pickWindow: PickWindow,
  contest: Pick<Contest, 'status' | 'drawnAt'>,
  sportEvent: EventTiming,
  match: MatchLock,
  now: Date,
): boolean {
  switch (pickWindow) {
    case PickWindow.UNTIL_EVENT_START:
      return areEventPicksRevealed(contest, sportEvent, now);
    case PickWindow.UNTIL_MATCH_START:
      if (contest.status === ContestStatus.DRAFT || contest.status === ContestStatus.OPEN) {
        return false;
      }
      return contest.status === ContestStatus.COMPLETED
        || isSportEventStatusFinished(sportEvent.status)
        || isMatchLocked(match, now);
  }
}

/**
 * One covered slot's pick window (#2016): when its picks close, and whether they are open now and
 * revealed. A slot's picks open once its matchups are known (every side of its games decided; a
 * slot played as a field at once) and close at its first Game, the contest's cutoff on that slot alone; they
 * are revealed from then. `hasClosed` is whether that cutoff has passed, which is not whether its
 * later games still take picks (`slotPicksClosed`). A slot no event plays yet has no window so far. There is no opening time: matchups becoming known is a state, not a time.
 */
export type SlotPickWindow = { closesAt: Date | null; isOpen: boolean; isRevealed: boolean; hasClosed: boolean };

/** A covered slot as its pick window reads it. */
type WindowedSlot = CoveredSlotTiming & { seasonSlotId: string; slotDefinitionId: string };

/** The slot's event as its pick window reads it: its timing, and which of its slots play matches. */
type WindowedEvent = EventTiming & { id: string; slotDefinitions: readonly Pick<SportEventSlotDefinition, 'id' | 'matchFormat'>[] };

/** One covered slot's window as its cutoff times it: on that slot alone for `SLOT` scope, else the whole contest's. */
function slotWindowTiming(cutoff: ContestCutoff, slot: WindowedSlot, sportEvent: WindowedEvent, locks: readonly GameLock[], scope: PickWindowScope): EventTiming {
  const ofSlot = cutoff.kind === ContestCutoffKind.FIRST_COVERED_GAME && scope === PickWindowScope.SLOT ? { ...cutoff, coveredSlots: [slot] } : cutoff;
  return cutoffTiming(ofSlot, sportEvent, locks);
}

/** Whether the slot is played as matches; one played as a field (a golf round, a race) has no matchups to wait for. */
function slotPlaysMatches(slot: Pick<WindowedSlot, 'slotDefinitionId'>, sportEvent: WindowedEvent): boolean {
  return sportEvent.slotDefinitions.some((definition) => definition.id === slot.slotDefinitionId && definition.matchFormat === MatchFormat.HEAD_TO_HEAD);
}

/**
 * Whether the slot's matchups decide if it is open at `now`, so whether `slotPickWindow` must be
 * told if they are known: its window still takes picks and it is played as matches. A closed slot is not open
 * whatever its matchups are. Called by the contests module's window reads before they ask
 * `EventGamesReads.slotsWithMatchupsKnown`, for the slots to name.
 *
 * Don't use for: whether the slot is open (`slotPickWindow`).
 */
export function slotWindowNeedsMatchups(
  contest: Pick<Contest, 'status' | 'drawnAt' | 'leagueStatus'>,
  cutoff: ContestCutoff,
  slot: WindowedSlot,
  sportEvent: WindowedEvent,
  locks: readonly GameLock[],
  now: Date,
  scope: PickWindowScope,
): boolean {
  return slotPlaysMatches(slot, sportEvent) && areEventPicksOpen(contest, slotWindowTiming(cutoff, slot, sportEvent, locks, scope), now);
}

/**
 * The pick window of one covered slot of a contest, at `now`: the contest's cutoff (`cutoffTiming`),
 * taken on that slot alone for `SLOT` scope, opened by `areEventPicksOpen` once the slot's matchups
 * are known and revealed by `areEventPicksRevealed`. `matchupsKnown` holds
 * the Season slots whose matchups are known (`EventGamesReads.slotsWithMatchupsKnown`), needed only
 * where `slotWindowNeedsMatchups`, and `locks` the lock of the Game a cutoff at one Game names,
 * read for no other cutoff. For `CONTEST` scope the caller passes the contest's first covered
 * slot, whose window every slot shares.
 */
export function slotPickWindow(
  contest: Pick<Contest, 'status' | 'drawnAt' | 'leagueStatus'>,
  cutoff: ContestCutoff,
  slot: WindowedSlot,
  sportEvent: WindowedEvent | undefined,
  matchupsKnown: ReadonlySet<string>,
  locks: readonly GameLock[],
  now: Date,
  scope: PickWindowScope,
): SlotPickWindow {
  if (sportEvent === undefined) return { closesAt: null, isOpen: false, isRevealed: false, hasClosed: false };
  const timing = slotWindowTiming(cutoff, slot, sportEvent, locks, scope);
  return {
    closesAt: timing.startDate,
    isOpen: (!slotPlaysMatches(slot, sportEvent) || matchupsKnown.has(slot.seasonSlotId)) && areEventPicksOpen(contest, timing, now),
    isRevealed: areEventPicksRevealed(contest, timing, now),
    hasClosed: hasSportEventStarted(timing, now),
  };
}

/**
 * Whether a contest's picking is over (#2016): it takes no more picks on any covered slot, since it
 * is final, its draw dealt them, or every covered slot's picks have all locked (`slotPicksClosed`):
 * at its window's lock, or at its last game's where games lock one by one (#4110). A contest in Set
 * up has not begun picking; a slot no event plays yet has not locked, so is still to be picked.
 */
export function isContestPickingOver(
  contest: Pick<Contest, 'status' | 'drawnAt'>,
  slots: readonly { allLocked: boolean }[],
): boolean {
  if (contest.status === ContestStatus.DRAFT) return false;
  if (!PICKING_STATUSES.includes(contest.status) || contest.drawnAt !== undefined) return true;
  return slots.every((slot) => slot.allLocked);
}
