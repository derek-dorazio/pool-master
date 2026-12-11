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
import type { EventLockGame, EventLockSlot, EventLocks, LockWrites, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { earliestLock, lockStartOf, lockTimeOf, LockSource, MatchStatus, nextLock, SeasonSlotStatus, type BackgroundJobOutcome, type LockTime } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { DomainEvents } from '../domain-events';
import { DomainEventType } from '../domain-events/domain-event';

interface LockTimeServiceDeps {
  seasons: Pick<SportLeagueSeasonRepository, 'findEventLocks' | 'writeLocks'>;
  /** What follows locks moving (`CONTEST_LOCKS_MOVED`): contests' go-live and reminders are worked out again. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  logger?: Pick<FastifyBaseLogger, 'info'>;
  /** The clock a lock is judged passed by (one clock, #3082). */
  now: Clock;
}

export class LockTimeService {
  constructor(private readonly deps: LockTimeServiceDeps) {}

  /**
   * The REFRESH_EVENT_LOCKS job: one read, then one write of every lock that moved, with
   * `CONTEST_LOCKS_MOVED` saying which ways when any did.
   */
  async refreshEventLocks(sportEventId: string): Promise<BackgroundJobOutcome> {
    const event = await this.deps.seasons.findEventLocks(sportEventId);
    if (event === null) return { changedCount: 0 };
    const { writes, earlier, later } = locksToWrite(event, this.deps.now());
    const changedCount = writes.slots.length + writes.games.length;
    if (changedCount === 0) return { changedCount };
    const followUps = await this.deps.domainEvents.collect({ type: DomainEventType.CONTEST_LOCKS_MOVED, sportEventId, earlier, later });
    await this.deps.seasons.writeLocks({ ...writes, jobs: followUps.jobs });
    followUps.queued();
    if (changedCount > 0) {
      this.deps.logger?.info({ sportEventId, slots: writes.slots.length, games: writes.games.length }, 'Worked out an event\'s lock times');
    }
    return { changedCount };
  }
}

/**
 * Every slot and Game lock of the event that moves at `now`, by the one rule (`nextLock`), and
 * whether any was set first or moved earlier, and any moved later.
 */
function locksToWrite(event: EventLocks, now: Date): { writes: Omit<LockWrites, 'jobs'>; earlier: boolean; later: boolean } {
  const slots: LockWrites['slots'][number][] = [];
  const games: LockWrites['games'][number][] = [];
  const ways = { earlier: false, later: false };
  const moved = (from: LockTime | null, to: LockTime) => {
    if (from === null || to.locksAt.getTime() < from.locksAt.getTime()) ways.earlier = true;
    else if (to.locksAt.getTime() > from.locksAt.getTime()) ways.later = true;
  };
  for (const slot of event.slots) {
    if (slot.status === SeasonSlotStatus.CANCELLED) continue;
    const gameLocks: LockTime[] = [];
    for (const game of slot.games) {
      if (!takesLock(game)) continue;
      // A kickoff fed as a day only locks by the profile's fallback on that day, not at its midnight (#3068).
      const candidate = game.kickoff === null ? null : lockTimeOf(lockStartOf(game.kickoff), event.profile, event.timeZone);
      const next = nextLock(game.lock, candidate, now);
      if (next !== null) {
        games.push({ gameId: game.gameId, ...next });
        moved(game.lock, next);
      }
      const lock = next ?? game.lock;
      if (lock !== null) gameLocks.push(lock);
    }
    const next = nextLock(slot.lock, slotCandidate(slot, gameLocks, event), now);
    if (next !== null) {
      slots.push({ seasonSlotId: slot.seasonSlotId, ...next });
      moved(slot.lock, next);
    }
  }
  return { writes: { slots, games, now }, ...ways };
}

/** A Game takes a lock unless it was cancelled or moved to another. */
function takesLock(game: EventLockGame): boolean {
  return !game.moved && game.status !== MatchStatus.CANCELLED;
}

/** The lock a slot's Games, else its posted start, else its window give it now; null with none of them. */
function slotCandidate(slot: EventLockSlot, gameLocks: readonly LockTime[], event: Pick<EventLocks, 'profile' | 'timeZone'>): LockTime | null {
  const fromGames = earliestLock(gameLocks);
  if (fromGames !== null) return fromGames;
  if (slot.startsAt !== null) return lockTimeOf({ kind: LockSource.START_TIME, startsAt: slot.startsAt }, event.profile, event.timeZone);
  if (slot.windowStartsAt !== null) return lockTimeOf({ kind: LockSource.WINDOW, windowStartsAt: slot.windowStartsAt }, event.profile, event.timeZone);
  return null;
}
