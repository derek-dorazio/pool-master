import type {
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideRecord,
  AdminOverrideStoredValue,
  AdminOverrideScope,
  AdminOverrideSubject,
  AdminOverrideKey,
  AdminOverrideNamedLocation,
  AdminOverrideSubjectRef,
  BackgroundJobStarter,
  Sport,
  StandingAdminOverride,
} from '../domain';

/**
 * A standing override, with what a list names its place by (#2644): the shown name of the event its
 * subject is in (#2314), or the Season's name for a Season's own fact.
 */
export type NamedStandingAdminOverride = StandingAdminOverride & {
  named: AdminOverrideNamedLocation;
};

/**
 * A standing override as the list of every one reads it (#3283): where it is, who entered it, and
 * the sync run and the open finding a row links out to.
 */
export type ListedStandingAdminOverride = NamedStandingAdminOverride & {
  /** The sport league of its event or Season, and what a link to one of its events names the sport by. */
  sportLeague: { id: string; name: string; sport: Sport; sportUrlSegment: string };
  /** Who entered it, named as screens name a person; null when that account is gone. */
  enteredBy: BackgroundJobStarter | null;
  /** The latest sync run that raised a finding about it: the run that last met it with a different value. Null when none has. */
  lastSyncRunId: string | null;
  /** Its open finding (the feed disagrees with it); null while none is open. */
  openFindingId: string | null;
};

/** An override of one of our rows as the row's read has it, with its open finding (null while none is open). */
export interface SubjectAdminOverride {
  override: AdminOverrideRecord;
  openFindingId: string | null;
}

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
/** One override a root admin releases, with the value it held when it closed (null for none). */
export interface AdminOverrideHeldClose {
  overrideId: string;
  closedValue: AdminOverrideStoredValue | null;
}

/** One correction a root admin keeps, with the feed value it is kept against. */
export interface AdminOverrideHeldKeep {
  overrideId: string;
  keptAgainstFeedValue: AdminOverrideStoredValue;
}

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
   * The standing overrides of these facts on every row in the scope, read under the scope's lock,
   * which it takes itself through the scope locks (`ScopeLocks`, #3501, #3555): what a feed's write step reads, in the unit of work that then writes, so no admin's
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
   * Every override, of any status, of these Games or of a side of one (#3500): what a bracket
   * reload asks before it removes matches, since a closed override still offers its actions and
   * its key refuses the delete. One read for the whole bracket, none for no Games.
   */
  overridesOnGames(gameIds: readonly string[]): Promise<AdminOverrideRecord[]>;
  /**
   * The standing overrides of these facts on any row of a sport league's events (a Game, a side of
   * one, a field row) or on one of its Seasons, each named by its event or Season (#3288, #2644):
   * what a change of the provider of the syncs that write those facts reaches. Oldest entry first.
   */
  standingOverridesOfLeague(sportLeagueId: string, facts: readonly AdminOverrideFact[]): Promise<NamedStandingAdminOverride[]>;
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
  /**
   * Every override a root admin can act on of one of our rows (#3284 slices 7+8): its standing
   * overrides, and its fills the feed replaced while their finding is open, oldest entry first,
   * each with its open finding. One read.
   */
  subjectOverrides(row: AdminOverrideSubjectRef): Promise<SubjectAdminOverride[]>;
  /** One override by its id, standing or closed; null for no such override. */
  find(overrideId: string): Promise<AdminOverrideRecord | null>;
  /**
   * These overrides by id, standing or closed, in no set order (#3349): those a Findings page's
   * rows are about. One read, however many; an id with no override is left out.
   */
  findByIds(overrideIds: readonly string[]): Promise<AdminOverrideRecord[]>;
  /** Opens a new override. The database refuses a second standing one for the fact and subject. */
  open(entry: AdminOverrideEntry): Promise<StandingAdminOverride>;
  /** Closes a standing override in a root admin's name; false when it no longer stood. */
  closeByAdmin(overrideId: string, close: AdminOverrideAdminClose): Promise<boolean>;
  /**
   * Closes each of a row's standing overrides as a root admin released it (#3284 slices 7+8),
   * each carrying the value it held: what Remove does for one override or a row's together.
   * Answers the ids it closed, in the order given; one that no longer stood is left out. Each value
   * is its own, so this is one guarded write per override, bounded by the facts of one subject
   * (`ADMIN_OVERRIDE_FACT_SUBJECTS`, four at most) until one statement can write different values.
   */
  closeEachReleased(closes: readonly AdminOverrideHeldClose[], close: Omit<AdminOverrideAdminClose, 'reason' | 'closedValue'>): Promise<string[]>;
  /**
   * Keeps each of a row's OPEN corrections over the feed value it is kept against (#3284 slices
   * 7+8), with one note: what Keep does for one override or a row's together. Answers the ids it
   * kept, in the order given; one no longer OPEN is left out. One guarded write per override, each
   * its own feed value, bounded as `closeEachReleased` is.
   */
  keepEachOverFeed(keeps: readonly AdminOverrideHeldKeep[], keep: Omit<AdminOverrideKeep, 'keptAgainstFeedValue'>): Promise<string[]>;
}
