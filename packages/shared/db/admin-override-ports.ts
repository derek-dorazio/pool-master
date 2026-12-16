import type {
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideRecord,
  AdminOverrideStoredValue,
  AdminOverrideSubject,
  EventName,
  StandingAdminOverride,
} from '../domain';

/** A standing override, and the event its Game is in. */
export interface StandingAdminOverrideOfEvent extends StandingAdminOverride {
  sportEventId: string;
  /** The event's shown name (#2314). */
  sportEventName: EventName;
}

/** A root admin's new entry: it opens standing, and its status is the owner's to write. */
export interface AdminOverrideEntry {
  subject: AdminOverrideSubject;
  kind: AdminOverrideKind;
  enteredByUserId: string;
  enteredAt: Date;
  note: string;
}

/** A root admin closing a standing override: removing it, or replacing it with a newer entry. */
export interface AdminOverrideAdminClose {
  reason: typeof AdminOverrideCloseReason.RELEASED_BY_ADMIN | typeof AdminOverrideCloseReason.SUPERSEDED_BY_ADMIN;
  closedByUserId: string;
  closedAt: Date;
  /** What the override held, in its fact's stored form: after this close the fact's column no longer holds it. */
  closedValue: AdminOverrideStoredValue | null;
}

/** A root admin's decision to keep a correction over the feed value it was held against. */
export interface AdminOverrideKeep {
  keptByUserId: string;
  keptAt: Date;
  keptNote: string;
  /** The feed's value the admin decided against: the override's `heldFeedValue` as the service read it. */
  keptAgainstFeedValue: AdminOverrideStoredValue;
}

/**
 * Root admin overrides (#3281): the reads a fact's writer and the admin entry make, and the admin's
 * own writes. A sync's effect on an override (`AdminOverrideSyncEffect`) is not here: it rides the
 * fact writer's own command, so it is written in that write's transaction.
 */
export interface AdminOverrideRepository {
  /**
   * The standing overrides of these facts on these Games and on their sides: one read for a whole
   * sync batch, however many Games. Each names its Game, and the side of it for a side's override.
   */
  standingOverridesForGames(gameIds: readonly string[], facts: readonly AdminOverrideFact[]): Promise<StandingAdminOverride[]>;
  /**
   * The standing overrides of these facts on any Game of a sport league's events, each with the
   * event its Game is in (#3288): what a change of the provider of the syncs that write those facts
   * reaches. Oldest entry first.
   */
  standingOverridesOfLeague(sportLeagueId: string, facts: readonly AdminOverrideFact[]): Promise<StandingAdminOverrideOfEvent[]>;
  /** The standing override of one fact of one row; null when none stands. */
  standingOverride(subject: AdminOverrideSubject): Promise<StandingAdminOverride | null>;
  /** One override by its id, standing or closed; null for no such override. */
  find(overrideId: string): Promise<AdminOverrideRecord | null>;
  /** Opens a new override. The database refuses a second standing one for the fact and subject. */
  open(entry: AdminOverrideEntry): Promise<StandingAdminOverride>;
  /** Keeps an OPEN correction over the feed; false when it no longer stood OPEN. */
  keepOverFeed(overrideId: string, keep: AdminOverrideKeep): Promise<boolean>;
  /** Closes a standing override in a root admin's name; false when it no longer stood. */
  closeByAdmin(overrideId: string, close: AdminOverrideAdminClose): Promise<boolean>;
}
