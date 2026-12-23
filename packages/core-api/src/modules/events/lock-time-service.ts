/**
 * Works out the lock times of one event's Season slots and Games (#3077, epic #3074): when entries
 * and picks on each close, which Poolmaster owns apart from the feed's start. A Game locks its
 * league's lead before its kickoff, or, for a kickoff fed as a day only, at the profile's fallback
 * time for that day; a slot at the earliest lock of its Games that are not cancelled
 * or moved, or, with none, before its posted start, or else at its date window's fallback time
 * (`lockTimeOf`). Each lock follows its start until it passes and is never rewritten after
 * (`nextLock`), so a game postponed or moved after its lock stays locked, and a start that goes
 * missing keeps the last lock. A cancelled slot or Game keeps whatever lock it had. Test slots go
 * the same way, from their own starts.
 */
import type { EventLockGame, EventLockRule, EventLockSlot, EventLocks, LockWrites, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { earliestLock, lockStartOf, lockTimeOf, LockSource, MatchStatus, nextLock, SeasonSlotStatus, type BackgroundJobOutcome, type LockTime, type StartWithPrecision } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { DomainEvents } from '../domain-events';
import { DomainEventType, type ContestLocksMoved } from '../domain-events/domain-event';

export interface LockTimeServiceDeps {
  seasons: Pick<SportLeagueSeasonRepository, 'findEventLocks' | 'writeLocks'>;
  /** What follows locks moving (`CONTEST_LOCKS_MOVED`): contests' go-live and reminders are worked out again. */
  domainEvents: Pick<DomainEvents, 'collectAll'>;
  logger?: Pick<FastifyBaseLogger, 'info'>;
  /** The clock a lock is judged passed by (one clock, #3082). */
  now: Clock;
}

export class LockTimeService {
  constructor(private readonly deps: LockTimeServiceDeps) {}

  /**
   * Works out the events' locks (#3117: one read and one write however many events, as an events
   * sync derives every event it made): one write of every lock that moved, with each moved event's
   * `CONTEST_LOCKS_MOVED` follow-ups. A single event is a set of one.
   */
  async refreshEventLocks(sportEventIds: readonly string[]): Promise<BackgroundJobOutcome> {
    const events = await this.deps.seasons.findEventLocks(sportEventIds);
    const now = this.deps.now();
    const moved = events.map((event) => ({ event, writes: locksToWrite(event, now) }))
      .filter(({ writes }) => writes.slots.length + writes.games.length > 0);
    if (moved.length === 0) return { changedCount: 0 };
    const followUps = await this.deps.domainEvents.collectAll(moved.map(({ event, writes }) => locksMovedEvent(event, writes)));
    const slots = moved.flatMap(({ writes }) => writes.slots);
    const games = moved.flatMap(({ writes }) => writes.games);
    await this.deps.seasons.writeLocks({ slots, games, now, jobs: followUps.jobs });
    followUps.queued();
    for (const { event: { sportEventId }, writes } of moved) {
      this.deps.logger?.info({ sportEventId, slots: writes.slots.length, games: writes.games.length }, 'Worked out an event\'s lock times');
    }
    return { changedCount: slots.length + games.length };
  }
}

/** What an event's lock writes say (#3440): each lock written beside the one it replaced, read from the locks the writes were worked out from. */
function locksMovedEvent(event: EventLocks, writes: Omit<LockWrites, 'jobs'>): ContestLocksMoved {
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
function locksToWrite(event: EventLocks, now: Date): Omit<LockWrites, 'jobs'> {
  const slots: LockWrites['slots'][number][] = [];
  const games: LockWrites['games'][number][] = [];
  for (const slot of event.slots) {
    if (slot.status === SeasonSlotStatus.CANCELLED) continue;
    const gameLocks: LockTime[] = [];
    for (const game of slot.games) {
      if (!takesLock(game)) continue;
      const next = gameLockOf(game, event, now);
      if (next !== null) games.push({ gameId: game.gameId, ...next });
      const lock = next ?? game.lock;
      if (lock !== null) gameLocks.push(lock);
    }
    const next = nextLock(slot.lock, slotCandidate(slot, gameLocks, event), now);
    if (next !== null) slots.push({ seasonSlotId: slot.seasonSlotId, ...next });
  }
  return { slots, games, now };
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
  const candidate = game.kickoff === null ? null : lockTimeOf(lockStartOf(game.kickoff), rule.profile, rule.timeZone);
  return nextLock(game.lock, candidate, now);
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
    return lock === null ? [] : [lock];
  });
  const next = nextLock(slot.lock, slotCandidate({ ...slot, startsAt: start.at, startsAtPrecision: start.precision }, gameLocks, event), now);
  return next ?? slot.lock;
}

/** A Game takes a lock unless it was cancelled or moved to another. */
function takesLock(game: Pick<EventLockGame, 'status' | 'moved'>): boolean {
  return !game.moved && game.status !== MatchStatus.CANCELLED;
}

/** The lock a slot's Games, else its posted start, else its window give it now; null with none of them. */
function slotCandidate(slot: EventLockSlot, gameLocks: readonly LockTime[], event: EventLockRule): LockTime | null {
  const fromGames = earliestLock(gameLocks);
  if (fromGames !== null) return fromGames;
  // A day-only posted start locks by the profile's fallback on that day, as a Game's does (#3097).
  if (slot.startsAt !== null && slot.startsAtPrecision !== null) return lockTimeOf(lockStartOf({ at: slot.startsAt, precision: slot.startsAtPrecision }), event.profile, event.timeZone);
  if (slot.windowStartsAt !== null) return lockTimeOf({ kind: LockSource.WINDOW, windowStartsAt: slot.windowStartsAt }, event.profile, event.timeZone);
  return null;
}
