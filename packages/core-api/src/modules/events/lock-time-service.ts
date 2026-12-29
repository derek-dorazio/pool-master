/**
 * Works out the lock times of one event's Season slots and Games (#3077, epic #3074): when entries
 * and picks on each close, which Poolmaster owns apart from the feed's start. A Game locks its
 * league's lead before its kickoff, or, for a kickoff fed as a day only, at the profile's fallback
 * time for that day; a slot at the earliest lock of its Games that are not cancelled
 * or moved, or, with none, before its posted start, or else at its date window's fallback time
 * (`lockTimeOf`). Each lock follows its start until it passes and is never rewritten after
 * (`nextLock`), so a game postponed or moved after its lock stays locked, and a start that goes
 * missing keeps the last lock. A cancelled slot or Game keeps whatever lock it had. Test slots go
 * the same way, from their own starts. A root admin may set a slot's or Game's lock by hand while
 * it has not passed, and clear it again (#3080); a fed start that gives an earlier lock still wins.
 *
 * Every writer of an event's locks takes the event's row lock before it reads them (#3080): the
 * refresh and a root admin's lock write take turns, so neither writes over what the other set.
 */
import type { EventLockGame, GameLockWrites, ScopeLocks, SlotLockWrites, SlotPlayWriter, SportEventRepository, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import {
  adminLockLatest,
  adminLockOptions,
  adminLockSetRefusal,
  AdminOverrideLockScope,
  earliestLock,
  lockStartOf,
  lockTimeOf,
  LockSource,
  MatchStatus,
  NO_CONTEST_REACH,
  nextLock,
  SeasonSlotStatus,
  slotCandidateOfGameLock,
  lockOf,
  type LockCandidate,
  type AdminLockConsequence,
  type AdminLockRow,
  type BackgroundJobOutcome,
  type LockAdjustRefusal,
  type LockClearRefusal,
  type LockProfile,
  type LockProfileChangeConsequence,
  type LockSetRefusal,
  type LockTime,
  type StartWithPrecision,
} from '@poolmaster/shared/domain';
import type { ApiErrorCode } from '@poolmaster/contract';
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { DomainEvents } from '../domain-events';
import { DomainEventType, type ContestLocksMoved } from '../domain-events/domain-event';
import type { EventLockRule } from '../sport-catalog/lock-rule-reader';
import type { EventLocks, EventLocksReads, EventLockSlot } from './event-locks-reader';
import type { SportEventChangedNotice } from '../notifications/contest-notices';
import { SportEventError } from './errors';
import { requireYearOpen, type ChampionshipYearFrozenRead } from '../championship/year-open';

/**
 * The row a root admin sets a lock on (#3080): one of an event's Season slots, or one of its Games.
 * A Season slot is played by one event at most (its event slot's unique key), so the event's row
 * lock covers it.
 */
export type AdminLockSubject = { seasonSlotId: string } | { gameId: string };

/** What a root admin may do with a row's lock now, and what each would do (#3080). */
export interface AdminLockOptions {
  lock: LockTime | null;
  /** Why the lock cannot be set by hand now, or null when it can. */
  adjustRefusal: LockAdjustRefusal | null;
  /** The latest time it may be set to: the lock its fed start gives, or null when no start is fed. */
  latestLocksAt: Date | null;
  /** Clearing the hand-set lock: why not, or what it would do. */
  clear: { refusal: LockClearRefusal | null; consequence: AdminLockConsequence | null };
}

/** What a sport league's new lock profile moves (`LockTimeService.lockProfileChange`). */
export interface LockProfileChange {
  /** The events to work out again, in id order. */
  sportEventIds: string[];
  consequence: LockProfileChangeConsequence;
}

/** Who moved a lock by hand, for the log. */
export interface AdminLockActor {
  userId: string;
}

export interface LockTimeServiceDeps {
  /** Whether the row's championship year takes no change any more (#4017): each root admin write here is refused then (`requireYearOpen`). */
  years: ChampionshipYearFrozenRead;
  /** What the events' locks are worked out from. */
  eventLocks: EventLocksReads;
  /** The slots' locks, written with the follow-up jobs of the move. */
  seasons: Pick<SportLeagueSeasonRepository, 'writeSlotLocks'>;
  /** The Games' locks, written after the slots' in the same unit of work. */
  slotPlayWriter: Pick<SlotPlayWriter, 'writeGameLocks'>;
  /** Whether the event is there at all, asked only when it has no such slot or Game. */
  sportEvents: Pick<SportEventRepository, 'existsById'>;
  /** A moved lock can move when a board reveals picks (#3114): a new schedule version of its event. */
  schedule: Pick<SportEventRepository, 'markScheduleChanged'>;
  /** The events' row locks every lock writer takes before its read (#3080). */
  locks: Pick<ScopeLocks, 'lock' | 'lockEach'>;
  /** What follows locks moving (`CONTEST_LOCKS_MOVED`): contests' go-live and reminders are worked out again. */
  domainEvents: Pick<DomainEvents, 'collectAll'>;
  /** Who the lock-moved email tells of a move (#3440): a root admin's move answers it before it is taken. */
  toldOfLockMove: Pick<SportEventChangedNotice, 'lockMovedReach'>;
  logger?: Pick<FastifyBaseLogger, 'info'>;
  /** The clock a lock is judged passed by (one clock, #3082). */
  now: Clock;
}

const REFUSAL_STATUS: { readonly [Refusal in LockSetRefusal | LockClearRefusal]: number } = {
  CHAMPIONSHIP_YEAR_CLOSED: 409,
  LOCK_NOT_TAKEN: 409,
  LOCK_PASSED: 409,
  LOCK_NOT_SET_BY_ADMIN: 409,
  LOCK_NOT_COMPUTED: 409,
  LOCK_NOT_AHEAD: 422,
  LOCK_AFTER_START: 422,
};

const REFUSAL_MESSAGE: { readonly [Refusal in LockSetRefusal | LockClearRefusal]: string } = {
  CHAMPIONSHIP_YEAR_CLOSED: 'Its championship year is closing or settled: nothing in it is changed any more.',
  LOCK_NOT_TAKEN: 'A cancelled slot, or a Game cancelled or moved to another, takes no lock.',
  LOCK_PASSED: 'Its lock has passed: a passed lock is never moved.',
  LOCK_NOT_SET_BY_ADMIN: 'Its lock was not set by hand, so there is none to clear.',
  LOCK_NOT_COMPUTED: 'Nothing dates it to work its lock out from: set a lock instead.',
  LOCK_NOT_AHEAD: 'A lock is set only to a time still ahead.',
  LOCK_AFTER_START: 'Its start already locks it earlier: a lock is never set after that, since nobody may pick after the start.',
};

export class LockTimeService {
  constructor(private readonly deps: LockTimeServiceDeps) {}

  /**
   * Works out the events' locks (#3117: one read and one write however many events, as an events
   * sync derives every event it made): one write of every lock that moved, with each moved event's
   * `CONTEST_LOCKS_MOVED` follow-ups. A single event is a set of one. Takes the events' row locks
   * first, in one statement in id order, so a root admin's lock write on one of them waits (#3080).
   */
  async refreshEventLocks(sportEventIds: readonly string[]): Promise<BackgroundJobOutcome> {
    await this.deps.locks.lockEach(AdminOverrideLockScope.SPORT_EVENT, sportEventIds);
    return this.refreshHeldEventLocks(sportEventIds, []);
  }

  /**
   * `refreshEventLocks` for a caller that already holds the events' row locks in its unit of work:
   * the event derivation, which takes them once for every step that needs them. `created` names the
   * events the same write created: no board has read their schedule yet (a board's covered events name
   * them for the first time), so their first locks give them no new schedule version (#3114).
   * Don't use for: a change to one slot's own start (`refreshHeldSlotLocks`).
   */
  async refreshHeldEventLocks(sportEventIds: readonly string[], created: readonly string[]): Promise<BackgroundJobOutcome> {
    const events = await this.deps.eventLocks.findEventLocks(sportEventIds);
    const now = this.deps.now();
    return { changedCount: await this.write(events.map((event) => ({ event, writes: locksToWrite(event, now) })), now, created) };
  }

  /**
   * Works out the lock of one slot of an event, and its Games', once a root admin moved that slot's
   * own start: a test slot started by hand, or a start entered (`EventDerivations`). A slot's lock
   * reads only its own Games, start and window (`locksToWrite`), so the event's other slots and
   * their Games are neither read nor written. The caller holds the event's row lock.
   * Don't use for: a write that reaches several slots of the event (`refreshHeldEventLocks`).
   */
  async refreshHeldSlotLocks(sportEventId: string, seasonSlotId: string): Promise<BackgroundJobOutcome> {
    const event = await this.deps.eventLocks.findSlotLocks({ sportEventId, seasonSlotId });
    if (event === null) return { changedCount: 0 };
    const now = this.deps.now();
    return { changedCount: await this.write([{ event, writes: locksToWrite(event, now) }], now, []) };
  }

  /**
   * What naming `profile` as a sport league's lock profile moves (#3080), from one read of its
   * unfinished events, by the one rule a refresh takes (`locksToWrite` under the new profile): the
   * events with a lock it moves, which the change refreshes by job, and its consequence counted
   * from the same read. A read: it takes no lock and writes nothing.
   */
  async lockProfileChange(sportLeagueId: string, profile: LockProfile): Promise<LockProfileChange> {
    const now = this.deps.now();
    const moved = (await this.deps.eventLocks.findUnfinishedEventLocks(sportLeagueId))
      .map((event) => ({ event, writes: locksToWrite({ ...event, profile }, now) }))
      .filter(({ writes }) => writes.slots.length + writes.games.length > 0);
    return {
      sportEventIds: moved.map(({ event }) => event.sportEventId),
      consequence: { events: moved.length, adminLocksMovedEarlier: moved.reduce((count, move) => count + adminLocksMoved(move), 0) },
    };
  }

  /**
   * What a root admin may do with one row's lock now (#3080): whether they may set it, and no
   * later than when, and whether they may clear the one they set, with why not or what it would
   * do, by the same functions the actions take. Neither once the event's championship year is
   * closing or settled (#4017). A read: it takes no lock.
   */
  async adminLockOptions(sportEventId: string, subject: AdminLockSubject): Promise<AdminLockOptions> {
    const event = await this.locksOf(sportEventId, subject);
    const now = this.deps.now();
    const row = rowOf(event, subject);
    if (await this.deps.years.isFrozen({ sportEventId })) {
      return { lock: row.lock, adjustRefusal: 'CHAMPIONSHIP_YEAR_CLOSED', latestLocksAt: null, clear: { refusal: 'CHAMPIONSHIP_YEAR_CLOSED', consequence: null } };
    }
    const options = adminLockOptions(row, now);
    const clear = {
      refusal: options.clear,
      consequence: options.clear === null && row.computed !== null ? await this.consequenceOf(lockMove(event, subject, row, row.computed, now)) : null,
    };
    return { lock: row.lock, adjustRefusal: options.adjust, latestLocksAt: options.adjust === null ? adminLockLatest(row) : null, clear };
  }

  /**
   * A root admin's lock on one of the event's slots or Games (#3080, epic #3074 §2d): allowed only
   * while the row's lock has not passed, and only to a time still ahead and no later than the lock a
   * fed start gives (`adminLockSetRefusal`). Its slot's other locks are worked out again over it in
   * the same write (a Game's lock moves its slot's), with `CONTEST_LOCKS_MOVED`; the event's other
   * slots are neither read nor written (#4124). Takes the event's
   * row lock before its read, so a refresh or another admin's write waits. Answers what it did.
   * 409 CHAMPIONSHIP_YEAR_CLOSED once the event's championship year is closing or settled (#4017), as for a clear.
   */
  async setAdminLock(sportEventId: string, subject: AdminLockSubject, locksAt: Date, actor: AdminLockActor): Promise<AdminLockConsequence> {
    return this.moveByHand(sportEventId, subject, actor, (row, now) => {
      const refusal = adminLockSetRefusal(row, locksAt, now);
      if (refusal !== null) throw refused(refusal);
      return { locksAt, lockSource: LockSource.ADMIN };
    });
  }

  /**
   * Clears a root admin's lock (#3080): the row goes back to the lock its start, its Games or its
   * window give, by the same rule and in the same kind of write as a set (`adminLockOptions`).
   */
  async clearAdminLock(sportEventId: string, subject: AdminLockSubject, actor: AdminLockActor): Promise<AdminLockConsequence> {
    return this.moveByHand(sportEventId, subject, actor, (row, now) => {
      const { clear } = adminLockOptions(row, now);
      if (clear !== null || row.computed === null) throw refused(clear ?? 'LOCK_NOT_COMPUTED');
      return row.computed;
    });
  }

  private async moveByHand(sportEventId: string, subject: AdminLockSubject, actor: AdminLockActor, lockTo: (row: AdminLockRow, now: Date) => LockTime): Promise<AdminLockConsequence> {
    await this.deps.locks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    await requireYearOpen(this.deps.years, { sportEventId });
    const event = await this.locksOf(sportEventId, subject);
    const now = this.deps.now();
    const row = rowOf(event, subject);
    const lock = lockTo(row, now);
    const move = lockMove(event, subject, row, lock, now);
    const consequence = await this.consequenceOf(move);
    await this.write([move], now, []);
    this.deps.logger?.info({
      action: 'events.lock.setByHand',
      sportEventId,
      ...subject,
      userId: actor.userId,
      previous: row.lock,
      lock,
      contestsTold: consequence.toldOfMove.contests,
    }, 'A root admin moved a lock');
    return consequence;
  }

  /**
   * What a hand move of the row is worked out from: the event with the one slot the row is, or its
   * Game is played in, since a Game's lock moves its slot's and no other. 404 when the event is
   * gone, or has no such row.
   */
  private async locksOf(sportEventId: string, subject: AdminLockSubject): Promise<EventLocks> {
    const event = 'seasonSlotId' in subject
      ? await this.deps.eventLocks.findSlotLocks({ sportEventId, seasonSlotId: subject.seasonSlotId })
      : await this.deps.eventLocks.findGameSlotLocks(sportEventId, subject.gameId);
    if (event !== null) return event;
    if (!await this.deps.sportEvents.existsById(sportEventId)) throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    throw rowNotFound(sportEventId, subject);
  }

  /** Who a move's lock-moved email tells: by the notice's own rule, from the same moved locks. */
  private async consequenceOf({ event, writes }: EventLockMove): Promise<AdminLockConsequence> {
    if (writes.slots.length + writes.games.length === 0) return { toldOfMove: NO_CONTEST_REACH };
    return { toldOfMove: await this.deps.toldOfLockMove.lockMovedReach(locksMovedEvent(event, writes)) };
  }

  /**
   * One write of every moved lock of the events, with each moved event's `CONTEST_LOCKS_MOVED`
   * follow-ups, and a new schedule version for each moved event but those just `created`; answers how many moved.
   */
  private async write(worked: readonly EventLockMove[], now: Date, created: readonly string[]): Promise<number> {
    const moved = worked.filter(({ writes }) => writes.slots.length + writes.games.length > 0);
    if (moved.length === 0) return 0;
    const followUps = await this.deps.domainEvents.collectAll(moved.map(({ event, writes }) => locksMovedEvent(event, writes)));
    const slots = moved.flatMap(({ writes }) => writes.slots);
    const games = moved.flatMap(({ writes }) => writes.games);
    await this.deps.seasons.writeSlotLocks({ slots, now, jobs: followUps.jobs });
    await this.deps.slotPlayWriter.writeGameLocks({ games, now });
    followUps.queued();
    await this.deps.schedule.markScheduleChanged(moved.map(({ event }) => event.sportEventId).filter((sportEventId) => !created.includes(sportEventId)));
    for (const { event: { sportEventId }, writes } of moved) {
      this.deps.logger?.info({ sportEventId, slots: writes.slots.length, games: writes.games.length }, 'Worked out an event\'s lock times');
    }
    return slots.length + games.length;
  }
}

/** The locks that move at `now`: the slots', which the sport catalog holds, and the Games', which the events do. */
interface LockWrites extends Pick<SlotLockWrites, 'slots'>, GameLockWrites {}

/** An event's locks as read, and the locks to write over them. */
interface EventLockMove {
  event: EventLocks;
  writes: LockWrites;
}

function refused(refusal: LockSetRefusal | LockClearRefusal): SportEventError {
  return new SportEventError(REFUSAL_MESSAGE[refusal], refusal satisfies ApiErrorCode, REFUSAL_STATUS[refusal]);
}

function rowNotFound(sportEventId: string, subject: AdminLockSubject): SportEventError {
  return 'seasonSlotId' in subject
    ? new SportEventError(`Sport event ${sportEventId} plays no Season slot ${subject.seasonSlotId}.`, 'LOCK_SLOT_NOT_FOUND', 404)
    : new SportEventError(`Sport event ${sportEventId} has no Game ${subject.gameId}.`, 'LOCK_GAME_NOT_FOUND', 404);
}

function rowOf(event: EventLocks, subject: AdminLockSubject): AdminLockRow {
  if ('seasonSlotId' in subject) {
    const slot = event.slots.find((each) => each.seasonSlotId === subject.seasonSlotId);
    if (slot === undefined) throw rowNotFound(event.sportEventId, subject);
    return { takesLock: slot.status !== SeasonSlotStatus.CANCELLED, lock: slot.lock, computed: storedOrNull(slotCandidate(slot, slotGameLocks(slot, event), event)) };
  }
  const game = event.slots.flatMap((slot) => slot.games).find((each) => each.gameId === subject.gameId);
  if (game === undefined) throw rowNotFound(event.sportEventId, subject);
  return { takesLock: takesLock(game), lock: game.lock, computed: storedOrNull(gameCandidate(game, event)) };
}

/**
 * The writes that set the row's lock to `lock`: the row's own write, over the lock it had, and every
 * other lock of its slot the rule moves over it (a Game's lock moves its slot's). The rule may move
 * the row again from there (a cleared slot whose Games move with it): its write is then the rule's.
 */
function lockMove(event: EventLocks, subject: AdminLockSubject, row: AdminLockRow, lock: LockTime, now: Date): EventLockMove {
  const worked = locksToWrite(withLock(event, subject, lock), now);
  const writes = 'seasonSlotId' in subject
    ? { ...worked, slots: withRowWrite(worked.slots, (slot) => slot.seasonSlotId === subject.seasonSlotId, { seasonSlotId: subject.seasonSlotId, ...lock }, row.lock) }
    : { ...worked, games: withRowWrite(worked.games, (game) => game.gameId === subject.gameId, { gameId: subject.gameId, ...lock }, row.lock) };
  return { event, writes };
}

/** The event as it reads with the row's lock set: the other locks are worked out over it. */
function withLock(event: EventLocks, subject: AdminLockSubject, lock: LockTime): EventLocks {
  return {
    ...event,
    slots: event.slots.map((slot) => ({
      ...slot,
      lock: 'seasonSlotId' in subject && slot.seasonSlotId === subject.seasonSlotId ? lock : slot.lock,
      games: slot.games.map((game) => ('gameId' in subject && game.gameId === subject.gameId ? { ...game, lock } : game)),
    })),
  };
}

/** The writes with the row's own: the rule's write of it if there is one, else its new lock, else none when that is the lock it had. */
function withRowWrite<Row extends LockTime>(writes: readonly Row[], isRow: (write: Row) => boolean, set: Row, had: LockTime | null): Row[] {
  const lock = writes.find(isRow) ?? set;
  const others = writes.filter((write) => !isRow(write));
  return sameLock(had, lock) ? others : [lock, ...others];
}

function sameLock(a: LockTime | null, b: LockTime): boolean {
  return a !== null && a.locksAt.getTime() === b.locksAt.getTime() && a.lockSource === b.lockSource;
}

/** What an event's lock writes say (#3440): each lock written beside the one it replaced, read from the locks the writes were worked out from. */
/** How many of the event's hand-set locks the move writes over: each gives way to an earlier lock from a fed start. */
function adminLocksMoved({ event, writes }: EventLockMove): number {
  const slotLocks = new Map(event.slots.map((slot) => [slot.seasonSlotId, slot.lock] as const));
  const gameLocks = new Map(event.slots.flatMap((slot) => slot.games.map((game) => [game.gameId, game.lock] as const)));
  const wasAdmin = (lock: LockTime | null | undefined) => lock?.lockSource === LockSource.ADMIN;
  return writes.slots.filter(({ seasonSlotId }) => wasAdmin(slotLocks.get(seasonSlotId))).length
    + writes.games.filter(({ gameId }) => wasAdmin(gameLocks.get(gameId))).length;
}

function locksMovedEvent(event: EventLocks, writes: LockWrites): ContestLocksMoved {
  const slotLock = new Map(event.slots.map((slot) => [slot.seasonSlotId, slot.lock?.locksAt ?? null]));
  const gameLock = new Map(event.slots.flatMap((slot) => slot.games.map((game) => [game.gameId, game.lock?.locksAt ?? null] as const)));
  return {
    type: DomainEventType.CONTEST_LOCKS_MOVED,
    sportEventId: event.sportEventId,
    slotLocks: writes.slots.map(({ seasonSlotId, locksAt }) => ({ seasonSlotId, locksAt, previousLocksAt: slotLock.get(seasonSlotId) ?? null })),
    gameLocks: writes.games.map(({ gameId, locksAt }) => ({ gameId, locksAt, previousLocksAt: gameLock.get(gameId) ?? null })),
  };
}

/** Every slot and Game lock of the event that moves at `now`, by the one rule (`nextLock`). */
function locksToWrite(event: EventLocks, now: Date): LockWrites {
  const slots: LockWrites['slots'][number][] = [];
  const games: LockWrites['games'][number][] = [];
  for (const slot of event.slots) {
    if (slot.status === SeasonSlotStatus.CANCELLED) continue;
    const gameLocks: LockCandidate[] = [];
    for (const game of slot.games) {
      if (!takesLock(game)) continue;
      const next = gameLockOf(game, event, now);
      if (next !== null) games.push({ gameId: game.gameId, ...next });
      const lock = next ?? game.lock;
      if (lock !== null) gameLocks.push(slotCandidateOfGameLock(lock, game.kickoff, event.profile, event.timeZone));
    }
    const next = nextLock(slot.lock, slotCandidate(slot, gameLocks, event), now);
    if (next !== null) slots.push({ seasonSlotId: slot.seasonSlotId, ...next });
  }
  return { slots, games, now };
}

/** A slot's Games' locks as they stand, as its lock is worked out from them. */
function slotGameLocks(slot: EventLockSlot, event: EventLockRule): LockCandidate[] {
  return slot.games.flatMap((game) => (takesLock(game) && game.lock !== null ? [slotCandidateOfGameLock(game.lock, game.kickoff, event.profile, event.timeZone)] : []));
}

/**
 * The one rule of a Game's lock (#3077): the lock it moves to at `now`, or null when it keeps the
 * one it has (`nextLock`), or takes none (cancelled or moved). Its league's lead before its
 * kickoff; a kickoff fed as a day only locks by the profile's fallback on that day, not at its
 * midnight (#3068). `refreshEventLocks` writes it over stored Games, and a bracket write puts it
 * in each new Game's insert (#3376), so both paths lock a Game alike.
 */
export function gameLockOf(game: Pick<EventLockGame, 'status' | 'moved' | 'kickoff' | 'lock'>, rule: EventLockRule, now: Date): LockTime | null {
  if (!takesLock(game)) return null;
  return nextLock(game.lock, gameCandidate(game, rule), now);
}

/** The lock a Game's kickoff gives under the profile, or null with none. */
function gameCandidate(game: Pick<EventLockGame, 'kickoff'>, rule: EventLockRule): LockCandidate | null {
  return game.kickoff === null ? null : lockTimeOf(lockStartOf(game.kickoff), rule.profile, rule.timeZone);
}

/**
 * The lock a slot of the event would have with this start (#3498), by the one rule `refreshEventLocks`
 * writes it by: what a root admin's start entry answers it will do before it is written. Its lock as
 * it stands where that has passed (`nextLock` keeps it) or no start moves it; null where the slot
 * is not the event's, or has no lock and gets none.
 */
export function slotLockWithStart(event: EventLocks, seasonSlotId: string, start: StartWithPrecision, now: Date): LockTime | null {
  const slot = event.slots.find((each) => each.seasonSlotId === seasonSlotId);
  if (slot === undefined) return null;
  const gameLocks = slot.games.flatMap((game) => {
    const lock = takesLock(game) ? gameLockOf(game, event, now) ?? game.lock : null;
    return lock === null ? [] : [slotCandidateOfGameLock(lock, game.kickoff, event.profile, event.timeZone)];
  });
  const next = nextLock(slot.lock, slotCandidate({ ...slot, startsAt: start.at, startsAtPrecision: start.precision }, gameLocks, event), now);
  return next ?? slot.lock;
}

/** A computed lock as a row stores it: without the day it was weighed by. */
function storedOrNull(candidate: LockCandidate | null): LockTime | null {
  return candidate === null ? null : lockOf(candidate);
}

/** A Game takes a lock unless it was cancelled or moved to another. */
function takesLock(game: Pick<EventLockGame, 'status' | 'moved'>): boolean {
  return !game.moved && game.status !== MatchStatus.CANCELLED;
}

/** The lock a slot's Games, else its posted start, else its window give it now; null with none of them. */
function slotCandidate(slot: EventLockSlot, gameLocks: readonly LockCandidate[], event: EventLockRule): LockCandidate | null {
  const fromGames = earliestLock(gameLocks);
  if (fromGames !== null) return fromGames;
  // A day-only posted start locks by the profile's fallback on that day, as a Game's does (#3097).
  if (slot.startsAt !== null && slot.startsAtPrecision !== null) return lockTimeOf(lockStartOf({ at: slot.startsAt, precision: slot.startsAtPrecision }), event.profile, event.timeZone);
  if (slot.windowStartsAt !== null) return lockTimeOf({ kind: LockSource.WINDOW, windowStartsAt: slot.windowStartsAt }, event.profile, event.timeZone);
  return null;
}
