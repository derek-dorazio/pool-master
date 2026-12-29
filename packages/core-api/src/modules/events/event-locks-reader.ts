/**
 * What the lock times of an event's Season slots and Games are worked out from (#3077). The Games
 * are the events owner's, each slot's status, start, window and lock, and its league's time zone,
 * are the sport catalog's, and the lock profile the league names is the platform's; this joins them.
 */
import type { EventLockGame, EventSlotKey, EventSlotLockGames, PlatformLockProfileRepository, SlotLockFacts, SlotPlayReader, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import type { EventLockRule } from '../sport-catalog/lock-rule-reader';

/** A Season slot an event plays, with what its lock reads. */
export interface EventLockSlot extends Omit<SlotLockFacts, 'sportLeague'> {
  games: readonly EventLockGame[];
}

/** One event's slots and Games as their locks are worked out from them. */
export interface EventLocks extends EventLockRule {
  sportEventId: string;
  slots: readonly EventLockSlot[];
}

/** What a lock is worked out from, as the services that work one out are handed it. */
export type EventLocksReads = Pick<EventLocksReader, 'findEventLocks' | 'findSlotLocks' | 'findGameSlotLocks' | 'findUnfinishedEventLocks'>;

export interface EventLocksReaderDeps {
  slotPlays: Pick<SlotPlayReader, 'findLockGames' | 'findUnfinishedLockGames' | 'findLockGamesOfSlot' | 'findLockGamesOfGame'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findSlotLockFacts'>;
  lockProfiles: Pick<PlatformLockProfileRepository, 'findByIds'>;
}

export class EventLocksReader {
  constructor(private readonly deps: EventLocksReaderDeps) {}

  /**
   * One entry per event that plays a slot (test slots too): its league's lock rule, and each slot
   * with its own facts and its Games'. A fixed number of reads however many events (#3117).
   * Called by: `LockTimeService.refreshHeldEventLocks`.
   * Don't use for: a lock profile change, which moves every unfinished event of the league
   * (`findUnfinishedEventLocks`), or the lock of one slot alone (`findSlotLocks`) or of one Game
   * (`findGameSlotLocks`).
   */
  async findEventLocks(sportEventIds: readonly string[]): Promise<EventLocks[]> {
    return this.locksOf(await this.deps.slotPlays.findLockGames(sportEventIds));
  }

  /**
   * What one slot's lock and its Games' are worked out from: its event with that slot alone. A
   * slot's lock reads only its own Games, start and window, so the event's other slots are not
   * needed. Null when the event does not play the slot. Called by: a root admin's move of one
   * slot's start (`LockTimeService.refreshHeldSlotLocks`), what an entered start will do to the
   * slot's lock (`SeasonSlotStartService`), and a root admin's lock on the slot (`LockTimeService`).
   * Don't use for: a write that reaches the event's other slots (`findEventLocks`), or a lock on
   * one Game (`findGameSlotLocks`).
   */
  async findSlotLocks(slot: EventSlotKey): Promise<EventLocks | null> {
    return this.locksOfOne(await this.deps.slotPlays.findLockGamesOfSlot(slot));
  }

  /**
   * The same for the slot this Game is played in, with all of that slot's Games: a Game's lock
   * moves its slot's, which is the earliest of them. Null when the event has no such Game. Called
   * by: a root admin's lock on one Game (`LockTimeService`).
   * Don't use for: a slot the caller names (`findSlotLocks`).
   */
  async findGameSlotLocks(sportEventId: string, gameId: string): Promise<EventLocks | null> {
    return this.locksOfOne(await this.deps.slotPlays.findLockGamesOfGame(sportEventId, gameId));
  }

  /**
   * The same, for every event of the sport league not yet completed or cancelled (#3080): what a
   * change of its lock profile can move a lock of. Called by: `LockTimeService.lockProfileChange`.
   * Don't use for: events known by id (`findEventLocks`).
   */
  async findUnfinishedEventLocks(sportLeagueId: string): Promise<EventLocks[]> {
    return this.locksOf(await this.deps.slotPlays.findUnfinishedLockGames(sportLeagueId));
  }

  private async locksOfOne(slot: EventSlotLockGames | null): Promise<EventLocks | null> {
    if (slot === null) return null;
    const [event] = await this.locksOf([slot]);
    return event ?? null;
  }

  /** The slots by the event that plays them, each with its own facts and its league's rule, asked once for all of them. */
  private async locksOf(played: readonly EventSlotLockGames[]): Promise<EventLocks[]> {
    if (played.length === 0) return [];
    const facts = await this.deps.seasons.findSlotLockFacts(played.map((slot) => slot.seasonSlotId));
    const profiles = await this.deps.lockProfiles.findByIds([...facts.values()].map((slot) => slot.sportLeague.platformLockProfileId));
    const events = new Map<string, { rule: EventLockRule; slots: EventLockSlot[] }>();
    for (const { sportEventId, seasonSlotId, games } of played) {
      const found = facts.get(seasonSlotId);
      const profile = found === undefined ? undefined : profiles.get(found.sportLeague.platformLockProfileId);
      if (found === undefined || profile === undefined) throw new Error(`Season slot ${seasonSlotId} of sport event ${sportEventId} has no lock facts.`);
      const { sportLeague: { timeZone }, ...slot } = found;
      const event = events.get(sportEventId) ?? { rule: { timeZone, profile }, slots: [] };
      event.slots.push({ ...slot, games });
      events.set(sportEventId, event);
    }
    return [...events].map(([sportEventId, { rule, slots }]) => ({ sportEventId, timeZone: rule.timeZone, profile: rule.profile, slots }));
  }
}
