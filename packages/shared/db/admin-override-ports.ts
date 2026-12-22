import type {
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideRecord,
  AdminOverrideStoredValue,
  AdminOverrideScope,
  AdminOverrideSubject,
  AdminOverrideKey,
  BackgroundJobStarter,
  EventName,
  Sport,
  StandingAdminOverride,
} from '../domain';

/** A standing override, and the name of the event its subject is in (its location names the event). */
export type StandingAdminOverrideOfEvent = StandingAdminOverride & {
  /** The event's shown name (#2314). */
  sportEventName: EventName;
};

/**
 * A standing override as the list of every one reads it (#3283): where it is, who entered it, and
 * the sync run and the open finding a row links out to.
 */
export type ListedStandingAdminOverride = StandingAdminOverrideOfEvent & {
  /** The sport league of its event, and what a link to one of its events names the sport by. */
  sportLeague: { id: string; name: string; sport: Sport; sportUrlSegment: string };
  /** Who entered it, named as screens name a person; null when that account is gone. */
  enteredBy: BackgroundJobStarter | null;
  /** The latest sync run that raised a finding about it: the run that last met it with a different value. Null when none has. */
  lastSyncRunId: string | null;
  /** Its open finding (the feed disagrees with it); null while none is open. */
  openFindingId: string | null;
};

/** A root admin's new entry: it opens standing, and its status is the owner's to write. */
export interface AdminOverrideEntry {
  subject: AdminOverrideKey;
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
   * Takes the lock of the scope (#3501): a root admin's action on an override takes it before it
   * reads the fact, so a feed's write step of the same scope waits for it, and it for that step.
   * It is held to the end of the open unit of work; with none open it throws.
   */
  lockScope(scope: AdminOverrideScope): Promise<void>;
  /**
   * The standing overrides of these facts on every row in the scope, read under the scope's lock
   * (#3501): what a feed's write step reads, in the unit of work that then writes, so no admin's
   * action can come between its read and its write. With no unit of work open it throws.
   */
  standingOverridesToWrite(scope: AdminOverrideScope, facts: readonly AdminOverrideFact[]): Promise<StandingAdminOverride[]>;
  /**
   * The standing overrides of these facts on these field rows (#3286): one read for a whole field
   * write, however many rows.
   */
  standingOverridesForFieldRows(sportEventParticipantIds: readonly string[], facts: readonly AdminOverrideFact[]): Promise<StandingAdminOverride[]>;
  /**
   * The standing overrides of any fact keyed to these rows of one kind (#3499): one read for a
   * writer's whole batch, however many rows. What `rowsHeldByOverrides` asks before a writer
   * removes rows.
   */
  standingOverridesOn(subject: AdminOverrideSubject, subjectIds: readonly string[]): Promise<StandingAdminOverride[]>;
  /**
   * The standing overrides of the tiers and prices of these field rows of one event, in every
   * slot's set (#3287): what a writer asks, beside `standingOverridesOn` the rows themselves, before
   * it removes field rows. One read however many rows, by the valuations' (event, field row) index.
   */
  standingOverridesOnValuationsOf(sportEventId: string, sportEventParticipantIds: readonly string[]): Promise<StandingAdminOverride[]>;
  /**
   * Every override, of any status, of these Games or of a side of one (#3500): what a bracket
   * reload asks before it removes matches, since a closed override still offers its actions and
   * its key refuses the delete. One read for the whole bracket, none for no Games.
   */
  overridesOnGames(gameIds: readonly string[]): Promise<AdminOverrideRecord[]>;
  /**
   * The standing overrides of these facts on any row of a sport league's events (a Game, a side of
   * one, a field row), each with its event's name (#3288): what a change of the provider of the syncs that write those facts
   * reaches. Oldest entry first.
   */
  standingOverridesOfLeague(sportLeagueId: string, facts: readonly AdminOverrideFact[]): Promise<StandingAdminOverrideOfEvent[]>;
  /**
   * Every standing override (OPEN or KEPT_OVER_FEED) of every fact in every league, oldest entry
   * first (#3283): what a root admin holds by hand. One read, however many.
   */
  standingOverrides(): Promise<ListedStandingAdminOverride[]>;
  /** The standing override of one fact of one row; null when none stands. */
  standingOverride(subject: AdminOverrideKey): Promise<StandingAdminOverride | null>;
  /**
   * The standing overrides of these keys, each naming its fact and location (#3349): what a
   * Findings page's replaced fills check Put back against. One read, however many; none for none.
   */
  standingOverridesOf(subjects: readonly AdminOverrideKey[]): Promise<StandingAdminOverride[]>;
  /** One override by its id, standing or closed; null for no such override. */
  find(overrideId: string): Promise<AdminOverrideRecord | null>;
  /**
   * These overrides by id, standing or closed, in no set order (#3349): those a Findings page's
   * rows are about. One read, however many; an id with no override is left out.
   */
  findByIds(overrideIds: readonly string[]): Promise<AdminOverrideRecord[]>;
  /** Opens a new override. The database refuses a second standing one for the fact and subject. */
  open(entry: AdminOverrideEntry): Promise<StandingAdminOverride>;
  /** Opens new overrides in one statement (#3287: one save's hand placements). The database refuses a second standing one for a fact and subject. */
  openMany(entries: readonly AdminOverrideEntry[]): Promise<void>;
  /** Keeps an OPEN correction over the feed; false when it no longer stood OPEN. */
  keepOverFeed(overrideId: string, keep: AdminOverrideKeep): Promise<boolean>;
  /** Closes a standing override in a root admin's name; false when it no longer stood. */
  closeByAdmin(overrideId: string, close: AdminOverrideAdminClose): Promise<boolean>;
  /** Closes standing overrides in a root admin's name, each with its own close (#3287: one save's superseded hand placements); one that no longer stood is left as it is. */
  closeManyByAdmin(closes: ReadonlyArray<{ overrideId: string; close: AdminOverrideAdminClose }>): Promise<void>;
}
