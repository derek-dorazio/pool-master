import type { AdminOverrideLockScope, AdminOverrideScope } from '../domain';

/**
 * A scope's row lock (#3501, #3555): the one way a service takes it, for every kind of scope the
 * fact policy table names (`AdminOverrideLockScope`). A value that two writers write (an event's
 * Games and the Game a slot names as its tiebreaker; an event's fed values and a root admin's
 * overrides) is written under its scope's lock, taken before either writer reads, so the two take
 * turns and each decides on what the other committed. The read of the standing overrides a feed's
 * write step makes takes it too, inside its adapter, through the same adapter. Held to the end of
 * the open unit of work; with none open it throws. Its place in the one lock order is
 * `architecture-rules.md` §5.
 */
export interface ScopeLocks {
  /** The scope's row; a scope whose row is gone takes nothing, and is not refused. */
  lock(scope: AdminOverrideScope): Promise<void>;
  /** The rows of several scopes of one kind, in one statement, in id order. */
  lockEach(kind: AdminOverrideLockScope, ids: readonly string[]): Promise<void>;
}
