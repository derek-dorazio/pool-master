import type {
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideRecord,
  AdminOverrideStoredValue,
  AdminOverrideScope,
  AdminOverrideSubject,
  AdminOverrideKey,
  AdminOverrideSubjectRef,
  AdminOverrideSyncEffect,
  BackgroundJobStarter,
  StandingAdminOverride,
} from '../domain';

/** A standing override with who entered it, as a value it stands on shows it (#3284). */
export type EnteredStandingAdminOverride = StandingAdminOverride & {
  /** Who entered it, named as screens name a person; null when that account is gone. */
  enteredBy: BackgroundJobStarter | null;
};

/**
 * A standing override as the list of every one reads it (#3283): where it is by id, who entered
 * it, and the sync run and the open finding a row links out to.
 */
export type ListedStandingAdminOverride = EnteredStandingAdminOverride & {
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

/** One correction a root admin keeps, with the feed value it is kept against. */
export interface AdminOverrideHeldKeep {
  overrideId: string;
  keptAgainstFeedValue: AdminOverrideStoredValue;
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
/** A standing hand placement in a slot's tier set (#3287): its override, its field row and the key of the tier it holds the row in. */
export interface StandingTierPlacement {
  overrideId: string;
  sportEventParticipantId: string;
  tierKey: string;
}

export interface AdminOverrideRepository {
  /**
   * The standing overrides of these facts on these Games and on their sides: one read for a whole
   * sync batch, however many Games. Each names its Game, and the side of it for a side's override.
   */
  standingOverridesForGames(gameIds: readonly string[], facts: readonly AdminOverrideFact[]): Promise<StandingAdminOverride[]>;
  /**
   * Takes the row lock of an override scope (#3501, #3555): the event's, the Season's or the
   * participants' whose rows its facts are kept on. A root admin's entry or action takes it before
   * it reads the fact, and a feed's write step reads its standing overrides under it, so the two
   * take turns. A scope whose row is gone takes nothing, and is not refused. Held to the end of the
   * open unit of work; with none open it throws. Its place in the one lock order is
   * `architecture-rules.md` §5.
   * Called by: `lockScopeOfFacts`, for an entry's or an action's proof of its lock.
   * Don't use for: a write of an event's own rows (`SportEventRepository.lockForWrite`).
   */
  lockScope(scope: AdminOverrideScope): Promise<void>;
  /**
   * The standing overrides of these facts on every row in the scope, read under the scope's lock,
   * which it takes itself (`lockScope`, #3501, #3555): what a feed's write step reads, in the unit of work that then writes, so no admin's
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
   * The standing overrides of the tiers of these field rows of one event, in every
   * slot's set (#3287): what a writer asks, beside `standingOverridesOn` the rows themselves, before
   * it removes field rows. One read however many rows, by the valuations' (event, field row) index.
   */
  standingOverridesOnValuationsOf(sportEventId: string, sportEventParticipantIds: readonly string[]): Promise<StandingAdminOverride[]>;
  /**
   * The standing hand placements of one slot's tier set (#3287): each standing tier override whose
   * valuation is in a tier, with its field row and that tier's key. What a tier list save asks to
   * learn which placements a dropped tier ends, in one read.
   */
  standingTierPlacementsIn(sportEventId: string, sportEventSlotId: string): Promise<StandingTierPlacement[]>;
  /**
   * Every override, of any status, of these Games or of a side of one (#3500): what a bracket
   * reload asks before it removes matches, since a closed override still offers its actions and
   * its key refuses the delete. One read for the whole bracket, none for no Games.
   */
  overridesOnGames(gameIds: readonly string[]): Promise<AdminOverrideRecord[]>;
  /**
   * The standing overrides of these facts on any row of a sport league's events (a Game, a side of
   * one, a field row), on one of its Seasons or their slots, or on one of its participants (#3288,
   * #2644), each located by id: what a change of the provider of the syncs that write those facts
   * reaches. Oldest entry first, in one read.
   * Called by: `SportLeagueService`, for a provider change's preview.
   * Don't use for: the overrides a feed's write must obey (`standingOverridesToWrite`, under the
   * scope's lock), or every league's (`standingOverrides`).
   */
  standingOverridesOfLeague(sportLeagueId: string, facts: readonly AdminOverrideFact[]): Promise<StandingAdminOverride[]>;
  /**
   * The standing kickoff overrides on Games of these Seasons of the league (#3288), each with its
   * Game's id, oldest entry first, in one read; none for no Seasons.
   * Called by: `ProviderRemapRows`, which compares each with the next provider's kickoff.
   * Don't use for: a league's overrides of any other fact (`standingOverridesOfLeague`).
   */
  standingKickoffsOfSeasons(sportLeagueId: string, sportLeagueSeasonIds: readonly string[]): Promise<Array<{ id: string; gameId: string }>>;
  /**
   * Every standing override (OPEN or KEPT_OVER_FEED) of every fact in every league, oldest entry
   * first (#3283): what a root admin holds by hand, each located by id, with who entered it and
   * the run and open finding about it. One read, however many.
   * Called by: `AdminOverrideActions.listStanding`, which names each one's place.
   * Don't use for: one row's overrides (`subjectOverrides`) or one league's (`standingOverridesOfLeague`).
   */
  standingOverrides(): Promise<ListedStandingAdminOverride[]>;
  /**
   * The standing overrides of any fact on these Games and on their sides (#3284), each with who
   * entered it: two reads, one per kind of row, however many sides.
   * None for no Games. Called by: `EventResultsReader`, to show each value with its source.
   * Don't use for: a feed's write (`standingOverridesToWrite`, under the scope's lock); a player's
   * box score stats, which this leaves out; every override (`standingOverrides`).
   */
  standingOverridesOfResults(gameIds: readonly string[]): Promise<EnteredStandingAdminOverride[]>;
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
  /**
   * One override by its id, standing or closed; null for no such override.
   * Don't use for: several overrides, such as a Findings page's rows (`findByIds`).
   */
  find(overrideId: string): Promise<AdminOverrideRecord | null>;
  /**
   * These overrides by id, standing or closed, in no set order (#3349): those a Findings page's
   * rows are about. One read, however many; an id with no override is left out.
   * Don't use for: one override (`find`).
   */
  findByIds(overrideIds: readonly string[]): Promise<AdminOverrideRecord[]>;
  /** Opens a new override. The database refuses a second standing one for the fact and subject. */
  open(entry: AdminOverrideEntry): Promise<StandingAdminOverride>;
  /** Opens new overrides in one statement (#3287: one save's hand placements). The database refuses a second standing one for a fact and subject. */
  openMany(entries: readonly AdminOverrideEntry[]): Promise<void>;
  /** Closes a standing override in a root admin's name; false when it no longer stood. */
  closeByAdmin(overrideId: string, close: AdminOverrideAdminClose): Promise<boolean>;
  /**
   * Closes standing overrides in a root admin's name, each with its own close: a row's overrides
   * Remove releases (#3284 slices 7+8), or one save's superseded hand placements (#3287). Answers
   * the ids it closed, in the order given; one that no longer stood is left as it is and out of the
   * answer. Each value is its own, so this is one guarded write per override, bounded by the facts
   * of one subject (`ADMIN_OVERRIDE_FACT_SUBJECTS`, four at most) or a save's few superseded
   * placements, until one statement can write different values (#2834).
   */
  closeManyByAdmin(closes: ReadonlyArray<{ overrideId: string; close: AdminOverrideAdminClose }>): Promise<string[]>;
  /**
   * Keeps each of a row's OPEN corrections over the feed value it is kept against (#3284 slices
   * 7+8), with one note: what Keep does for one override or a row's together. Answers the ids it
   * kept, in the order given; one no longer OPEN is left out. One guarded write per override, each
   * its own feed value, bounded as `closeManyByAdmin` is.
   */
  keepEachOverFeed(keeps: readonly AdminOverrideHeldKeep[], keep: Omit<AdminOverrideKeep, 'keptAgainstFeedValue'>): Promise<string[]>;
  /**
   * Removes every override of a participant about to be deleted: of its own facts (#3285) and of
   * its box score stats (#3284). Their keys refuse the delete otherwise; their findings go with
   * them. In the caller's unit of work.
   * Called by: `ParticipantService.delete`.
   * Don't use for: a root admin taking an override off (`closeByAdmin`), which keeps its record.
   */
  deleteOfParticipant(participantId: string): Promise<void>;
  /**
   * Removes every override of a sport league's Seasons and Season slots (a stated schedule, #2644;
   * an entered start, #3498) as the league is deleted. Their keys refuse the delete otherwise. In
   * the caller's unit of work.
   * Called by: `SportLeagueService.deleteSportLeague`.
   * Don't use for: a root admin taking an override off (`closeByAdmin`), which keeps its record.
   */
  deleteOfSportLeague(sportLeagueId: string): Promise<void>;
  /**
   * Removes every override of an event about to be deleted (#3499, #3500, #3284, #3285, #3287): its
   * own facts, its Games', their sides' and box scores', its field rows' and its tier sets'. Their
   * keys refuse the delete otherwise. In the caller's unit of work, before the rows go.
   * Called by: the events owner's delete of an event.
   * Don't use for: field rows alone (`deleteOfFieldRows`), or a root admin taking an override off
   * (`closeByAdmin`), which keeps its record.
   */
  deleteOfSportEvent(sportEventId: string): Promise<void>;
  /**
   * Removes every override of field rows about to be deleted (#3499, #3287), of their
   * tiers, and of the matches that go with them. Their keys refuse the delete otherwise. In the
   * caller's unit of work, before the rows go; one statement a kind, none for a kind with no ids.
   * Called by: the events owner's deletes of field rows.
   * Don't use for: a whole event (`deleteOfSportEvent`).
   */
  deleteOfFieldRows(rows: AdminOverrideFieldRowDelete): Promise<void>;
  /**
   * Removes the overrides named, each on a held match its event's bracket reload no longer names
   * (#3500). Their keys refuse the match's delete otherwise. In the caller's unit of work, before the
   * matches go; one statement, none for no ids.
   * Called by: the events owner's reload of a bracket, with the ids its hold read answered.
   * Don't use for: a root admin taking an override off (`closeByAdmin`), which keeps its record.
   */
  deleteOfDroppedMatches(overrideIds: readonly string[]): Promise<void>;
  /**
   * The standing overrides of these tier set valuations: a tier a root admin set by hand
   * (#3287). One read; none for no ids.
   * Returns: each override's id and fact by its valuation's id, a valuation with none left out.
   * Called by: the events owner's field reads, for each row's hand values.
   * Don't use for: an override's whole record (`findStanding`'s reads by subject).
   */
  findStandingOfValuations(valuationIds: readonly string[]): Promise<ReadonlyMap<string, readonly AdminOverrideOfValuation[]>>;
}

/** A standing override of a tier set valuation: which it is, and the fact it sets. */
export interface AdminOverrideOfValuation {
  id: string;
  fact: AdminOverrideFact;
}

/** The field rows being deleted, and the matches deleted with them. */
export interface AdminOverrideFieldRowDelete {
  /** The rows' events: their valuations are found by event and row. */
  sportEventIds: readonly string[];
  sportEventParticipantIds: readonly string[];
  sportEventRoundMatchIds: readonly string[];
}

/**
 * A sync's effect on the overrides its write met (#3281, #3975): the admin overrides owner's one
 * write of it, handed to a fact's writer that another owner builds, so the fact and its override
 * still change in the same unit of work and the fact's adapter queries no override table.
 */
export interface AdminOverrideSyncEffectWriter {
  /**
   * Closes or holds each override as its effect says, at `at`; one that no longer stands is left
   * as it is. One guarded write per effect: a standing override is rare, so a run has few or none.
   * Called by: the adapter of a fed fact's writer, inside that write's unit of work (the week poll
   * writer, and the participant and roster writers).
   * Don't use for: a root admin's own close or keep (`AdminOverrideRepository.closeByAdmin`,
   * `keepEachOverFeed`); a service never calls this, the fact's write does.
   */
  applySyncEffects(effects: readonly AdminOverrideSyncEffect[], at: Date): Promise<void>;
}
