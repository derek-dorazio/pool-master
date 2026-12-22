/**
 * The sport event's row lock, for a service (#3555): the one way a service takes it. A value of
 * an event that two writers write (its Games and the Game a slot names as its tiebreaker; its
 * fed values and a root admin's overrides, #3501) is written under it, taken before either
 * writer reads, so the two take turns and each decides on what the other committed. It is the
 * first lock its unit takes after any sport league or Season (`architecture-rules.md` §5).
 */
export interface SportEventLocks {
  /** The event's row, until the unit of work ends. */
  lockEvent(sportEventId: string): Promise<void>;
  /** Several events' rows in one statement, in id order, until the unit of work ends. */
  lockEvents(sportEventIds: readonly string[]): Promise<void>;
}
