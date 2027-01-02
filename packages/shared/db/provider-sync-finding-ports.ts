import type {
  AdminOverrideFact,
  BackgroundJobRequest,
  ProviderSyncFinding,
  ProviderSyncFindingKind,
  ProviderSyncFindingOpened,
  ProviderSyncFindingRaise,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatusChange,
  ProviderSyncKind,
  SetupCheckOpenFindings,
  ProviderRowRef,
} from '../domain';
import type { SportLeagueFailedSync } from './sport-catalog-ports';
import type { OpenStartFinding } from './upcoming-starts-ports';

/**
 * The parts every question about OPEN findings names: the kind. Each question below adds the
 * subject it is about, all required unless the question says otherwise.
 */
interface OpenOfKind {
  kind: ProviderSyncFindingKind;
}

/** A league's findings against one Provider. */
interface OfLeagueAtProvider extends OpenOfKind {
  sportLeagueId: string;
  provider: ProviderRowRef;
}

/** A league's findings against any of these Providers (the identity action maps at every provider that names our keys, #3288). */
interface OfLeagueAtProviders extends OpenOfKind {
  sportLeagueId: string;
  providers: readonly ProviderRowRef[];
}

/** One event's findings in its league. */
interface OfEvent extends OpenOfKind {
  sportLeagueId: string;
  sportEventId: string;
}

/** One event's findings against one Provider. */
type OfEventAtProvider = OfEvent & { provider: ProviderRowRef };

/** A subject raised now about an event and provider value, naming this participant (none counting as one). */
export interface ProviderSyncFindingMovedSubject {
  sportEventId: string;
  providerValue: string;
  participantId: string | null;
}

/** A league's OPEN findings of one kind about any of these provider values, for `findOpenOfLeagueValues`. */
export interface ProviderSyncFindingLeagueValues extends OpenOfKind {
  sportLeagueId: string;
  providerValues: readonly string[];
}

/** How many of a sport league's OPEN findings a count names (#3303). */
export interface ProviderSyncFindingLeagueCount {
  sportLeagueId: string;
  count: number;
}

/** An open finding about an override, as the count of what needs action groups it: its league, and its override's fact and row. */
export interface ProviderSyncFindingAboutOverride {
  id: string;
  sportLeagueId: string;
  adminOverride: { id: string; fact: AdminOverrideFact; subjectId: string };
}

/**
 * How many of one sport league's OPEN findings name each Season slot and each event (#3409): a
 * finding naming both counts for both; a slot or event with none is left out.
 */
export interface ProviderSyncFindingSubjectCounts {
  bySeasonSlot: ReadonlyMap<string, number>;
  bySportEvent: ReadonlyMap<string, number>;
}

/** A sport league's OPEN findings of one severity, for the Sports page. */
export interface ProviderSyncFindingOpenCount {
  sportLeagueId: string;
  severity: ProviderSyncFindingSeverity;
  count: number;
}

/** The sync findings table (#1999): one row per kind and subject. */
export interface ProviderSyncFindingRepository {
  /**
   * Raises each finding in a fixed number of statements, however many: a new subject gets a row,
   * OPEN; one seen before takes the new severity and name and counts the sighting. A RESOLVED one
   * opens again; a WAIVED one stays waived. `jobs`, the raise's follow-ups (#3060), are written in
   * the same transaction. Returns the findings that are newly OPEN.
   */
  raise(raises: readonly ProviderSyncFindingRaise[], seenAt: Date, jobs?: readonly BackgroundJobRequest[]): Promise<ProviderSyncFindingOpened[]>;
  /** How many OPEN findings of this severity a sport league has (#2032): one count. */
  countOpen(filter: { sportLeagueId: string; severity: ProviderSyncFindingSeverity }): Promise<number>;
  /**
   * How many OPEN findings of these severities about no override each sport league has (#3308,
   * #3303), a league with none left out: each is a Findings row of its own, so the Findings menu's
   * count and a league's Issues number add these to the league's rows of `openAboutOverrides`
   * (#3284 slices 7+8). One grouped count.
   */
  countOpenNotAboutOverridesByLeague(severities: readonly ProviderSyncFindingSeverity[]): Promise<ProviderSyncFindingLeagueCount[]>;
  /**
   * Each sport league's OPEN findings counted by severity (#1999), a league or severity with none
   * left out, and without a failed sync whose run is kept, which `findFailedSyncs` lists with its
   * run (#2092). One grouped count.
   * Called by: `SportLeagueOverviewReader`.
   * Don't use for: how many need action (`FindingsService.countNeedingAction`).
   */
  countOpenByLeagueAndSeverity(): Promise<ProviderSyncFindingOpenCount[]>;
  /**
   * Every sync that failed and has not completed since (#2092): its OPEN SYNC_FAILED finding, with
   * its latest failed run while it is kept. One read.
   * Called by: `SportLeagueOverviewReader`.
   * Don't use for: a league's runs (`ProviderSyncRunRepository`).
   */
  findFailedSyncs(): Promise<SportLeagueFailedSync[]>;
  /**
   * Every OPEN start finding (`isStartFinding`, #3065) with what it is about, by id. One read.
   * Called by: `UpcomingStartsReader`.
   * Don't use for: the Findings page's rows (`findPage`), or one league's (`findOpenOfLeagueKinds`).
   */
  findOpenStartFindings(): Promise<OpenStartFinding[]>;
  /**
   * Every OPEN finding of these severities about an override, with its league and its override's
   * fact and row (#3284 slices 7+8): what the count of what needs action groups into the rows the
   * Findings list shows, one per row however many of its facts have findings. One read; as many as
   * there are open findings about overrides, which a root admin closes.
   */
  openAboutOverrides(severities: readonly ProviderSyncFindingSeverity[]): Promise<ProviderSyncFindingAboutOverride[]>;
  /**
   * How many of one sport league's OPEN findings of these severities name each Season slot and each
   * event (#3409): the same severities as the Findings menu's count, one per finding, grouped by subject. One grouped count.
   */
  countOpenOfSeveritiesBySubject(sportLeagueId: string, severities: readonly ProviderSyncFindingSeverity[]): Promise<ProviderSyncFindingSubjectCounts>;
  /**
   * A sport league's OPEN findings of these kinds and severities (#3303), one entry a kind it has
   * open: how many, and the first seen of them with its slot. What the league's setup checks are
   * once it is switched on, asked with the severities that need action, so they agree with the
   * Issues count. Two reads, a grouped count and the first of each kind, however many are open;
   * none for no kinds.
   */
  findOpenOfLeagueKinds(sportLeagueId: string, kinds: readonly ProviderSyncFindingKind[], severities: readonly ProviderSyncFindingSeverity[]): Promise<SetupCheckOpenFindings[]>;
  /**
   * Resolves, as the system, a league's OPEN WARNING and INFO findings against a Provider, of any
   * kind (#2032): the switch away from it, after which nothing syncs that feed for the league.
   * One statement; returns how many.
   */
  resolveOpenBelowError(filter: { sportLeagueId: string; providers: readonly ProviderRowRef[] }, resolvedAt: Date): Promise<number>;
  /** The provider values of a league's OPEN findings of the kind against a Provider, among those given (#2032). One read. */
  findOpenLeagueValues(filter: { kind: ProviderSyncFindingKind; sportLeagueId: string; provider: ProviderRowRef; providerValues: readonly string[] }): Promise<Set<string>>;
  // Each question below resolves, as the sync, the OPEN findings of one kind about one subject, in
  // one statement, and returns how many it resolved (#2979: one method per question, never a filter).

  /** An event's findings, whatever Provider they name (#2015): an app check on the event no longer finds what it raised. */
  resolveOpenOfEvent(question: OfEvent, resolvedAt: Date): Promise<number>;
  /** An event's findings naming a Provider: an event check that no longer finds what it raised. */
  resolveOpenOfEventAtProvider(question: OfEventAtProvider, resolvedAt: Date): Promise<number>;
  /**
   * An event's findings naming a Provider, but those about one of `exceptProviderValues` (#2223):
   * the participants an event check still finds. A finding naming no value always stays open, the
   * list empty or not: missing data never resolves a finding (#2997).
   */
  resolveOpenOfEventAtProviderExceptValues(question: OfEventAtProvider & { exceptProviderValues: readonly string[] }, resolvedAt: Date): Promise<number>;
  /** An event's findings naming a Provider about one of these provider values (#2476): the subjects a sync found fixed. */
  resolveOpenOfEventValues(question: OfEventAtProvider & { providerValues: readonly string[] }, resolvedAt: Date): Promise<number>;
  /**
   * An event's findings about the event alone or about this one match, whatever Provider they name
   * (#3833): a root admin's entry on the match's Game decides on the feed's result for it, and on a
   * whole batch the window refused. Another match's stay open.
   */
  resolveOpenOfEventAndMatch(question: OfEvent & { sportEventRoundMatchId: string }, resolvedAt: Date): Promise<number>;
  /** An event's findings naming a Provider about one of these matches (#3656): the series a score sync found its Games fit. */
  resolveOpenOfEventMatches(question: OfEventAtProvider & { sportEventRoundMatchIds: readonly string[] }, resolvedAt: Date): Promise<number>;
  /** One sync's findings about its own outcome (#2092, #4494), of these kinds: its league, its event (null for a league's events sync), Provider and sync kind. */
  resolveOpenOfSyncRun(question: { kinds: readonly ProviderSyncFindingKind[]; sportLeagueId: string; sportEventId: string | null; provider: ProviderRowRef; syncKind: ProviderSyncKind }, resolvedAt: Date): Promise<number>;
  /** A Provider's findings about one sync kind in these leagues (#3282): the leagues a load of the kind is for. */
  resolveOpenOfLeaguesAtSyncKind(question: OpenOfKind & { provider: ProviderRowRef; sportLeagueIds: readonly string[]; syncKind: ProviderSyncKind }, resolvedAt: Date): Promise<number>;
  /**
   * A Provider's findings about a sync kind in every league, but those about a league and sync
   * kind in `except` (#3282): the loads still overdue. A finding naming no sync kind always stays
   * open, the list empty or not: missing data never resolves a finding (#2997).
   */
  resolveOpenOfProviderExceptLeagueSyncKinds(question: OpenOfKind & { provider: ProviderRowRef; except: readonly { sportLeagueId: string; syncKind: ProviderSyncKind }[] }, resolvedAt: Date): Promise<number>;
  /**
   * Providers' findings in every league, in one statement however many Providers are named (#3150).
   *
   * Cases:
   * - every-league: every league's (a Provider that answers again, a secret now set)
   * - except-leagues: every league's but those of the Provider's `exceptSportLeagueIds` (#2070): the leagues it still syncs
   */
  resolveOpenOfProviders(question: OpenOfKind & { providers: readonly { provider: ProviderRowRef; exceptSportLeagueIds?: readonly string[] }[] }, resolvedAt: Date): Promise<number>;
  /** A Provider's findings in every league but those about one of `exceptProviderValues` (#2013): the Games that still hold one. A finding naming no subject always stays open (#2997). */
  resolveOpenOfProviderExceptValues(question: OpenOfKind & { provider: ProviderRowRef; exceptProviderValues: readonly string[] }, resolvedAt: Date): Promise<number>;
  /** A Provider's findings in every league but those naming one of `exceptSeasonSlotIds` (#2383): the slots that still hold one. A finding naming no subject always stays open (#2997). */
  resolveOpenOfProviderExceptSlots(question: OpenOfKind & { provider: ProviderRowRef; exceptSeasonSlotIds: readonly string[] }, resolvedAt: Date): Promise<number>;
  /** A Provider's findings in every league but those naming one of `exceptSportLeagueSeasonIds` (#2644): the Seasons that still hold one. A finding naming no Season always stays open (#2997). */
  resolveOpenOfProviderExceptSeasons(question: OpenOfKind & { provider: ProviderRowRef; exceptSportLeagueSeasonIds: readonly string[] }, resolvedAt: Date): Promise<number>;
  /**
   * A Provider's findings about these events, but those about an event and Season slot in `except`
   * (#3523): the events a check read, and the pairs still held. A finding about an event the check
   * did not read stays as it is, so a read bounded to some events resolves nothing outside them.
   */
  resolveOpenOfProviderEventsExceptSlots(question: OpenOfKind & { provider: ProviderRowRef; sportEventIds: readonly string[]; except: readonly { sportEventId: string; seasonSlotId: string }[] }, resolvedAt: Date): Promise<number>;
  /**
   * The findings naming any of these Season slots, whatever league or Provider they name: an app
   * check on the slots that no longer finds what it raised (#2158, #2670).
   * Don't use for: what a Re-settle corrected (`resolveOpenOfSeasonSlotNotSeenSince`).
   */
  resolveOpenOfSeasonSlots(question: OpenOfKind & { seasonSlotIds: readonly string[] }, resolvedAt: Date): Promise<number>;
  /**
   * A settle's own resolve (#3301): the OPEN SLOT_NOT_SETTLED and SLOT_NOT_PLAYED (#2644) findings of
   * the real slots it moved to COMPLETED or CANCELLED, in the unit of work that moved them, so a
   * settled slot never shows one and a settle that rolls back leaves it open. One statement for both
   * kinds. Called by: the one write of a slot's status (`SlotStatusRepository`).
   * Don't use for: any other finding of a slot (`resolveOpenOfSeasonSlots`).
   */
  resolveOpenOfSlotFinish(seasonSlotIds: readonly string[], resolvedAt: Date): Promise<number>;
  /**
   * The OPEN finding that an event has a round with no scores yet, resolved once it has none.
   * Called by: the one write of a round's results (`SportEventRoundRepository`), in its unit of work.
   * Don't use for: any other finding of an event (`resolveOpenOfEvent`).
   */
  resolveEventRoundNotScored(sportEventId: string, resolvedAt: Date): Promise<number>;
  /**
   * The findings naming the Season slot last seen before `lastSeenBefore` (18.B): a Re-settle closes
   * what was raised before it began, and one raised again while it ran stays open.
   * Due: a Re-settle's own start: an open finding not seen since it was asked for is resolved.
   * Don't use for: a check that no longer finds what it raised (`resolveOpenOfSeasonSlots`).
   */
  resolveOpenOfSeasonSlotNotSeenSince(question: OpenOfKind & { seasonSlotId: string; lastSeenBefore: Date }, resolvedAt: Date): Promise<number>;
  /** A cup's findings (#2036): those its crowning settles. */
  resolveOpenOfCup(question: OpenOfKind & { cupId: string }, resolvedAt: Date): Promise<number>;
  /**
   * Resolves the OPEN findings of the kind about these root admin overrides (#3281); answers how many.
   *
   * Cases:
   * - by-sync: `resolvedByUserId` null: a sync's write closed the overrides
   * - by-admin: the root admin whose action on the override closed its finding
   */
  resolveOpenOfOverrides(question: OpenOfKind & { adminOverrideIds: readonly string[]; resolvedByUserId: string | null }, resolvedAt: Date): Promise<number>;
  /** Whether the override has an OPEN finding of the kind (#3281): what its own actions are offered by. */
  hasOpenOfOverride(question: OpenOfKind & { adminOverrideId: string }): Promise<boolean>;
  /**
   * The Season's open findings of the kind, resolved. Called by: the sport catalog owner's write of
   * a Season's schedule stated complete (#2644).
   * Don't use for: the Seasons a sync left out (`resolveOpenOfProviderExceptSeasons`).
   */
  resolveOpenOfSeason(question: OpenOfKind & { sportLeagueSeasonId: string }, resolvedAt: Date): Promise<number>;
  /** The findings of any of these sport leagues (#2922): the leagues a championship year check no longer finds holding it. */
  resolveOpenOfLeagues(question: OpenOfKind & { sportLeagueIds: readonly string[] }, resolvedAt: Date): Promise<number>;
  /**
   * A league's findings but those naming one of `exceptParticipantIds` (#2347): our own participants
   * a check still finds. A finding naming no participant always stays open, the list empty or not:
   * missing data never resolves a finding (#2997).
   */
  resolveOpenOfLeagueExceptParticipants(question: OpenOfKind & { sportLeagueId: string; exceptParticipantIds: readonly string[] }, resolvedAt: Date): Promise<number>;
  /**
   * A league's findings against a Provider, on any event or none: a sync that no longer finds what
   * it raised.
   * Don't use for: a whole-league check that raised again what it still found
   * (`resolveOpenOfLeagueAtProviderNotSeenSince`).
   */
  resolveOpenOfLeagueAtProvider(question: OfLeagueAtProvider, resolvedAt: Date): Promise<number>;
  /**
   * A league's findings against a Provider, on any event or none, last seen before `lastSeenBefore`:
   * a whole-league check that raised again everything it still found this run (#2032, #2537).
   * Due: a sync run's stamp: an open finding not seen since this run started is resolved.
   * Don't use for: a sync that found nothing to raise (`resolveOpenOfLeagueAtProvider`).
   */
  resolveOpenOfLeagueAtProviderNotSeenSince(question: OfLeagueAtProvider & { lastSeenBefore: Date }, resolvedAt: Date): Promise<number>;
  /** A league's findings against one of these Providers about one of these provider values, on any event or none (#2069, #2433). */
  resolveOpenOfLeagueValues(question: OfLeagueAtProviders & { providerValues: readonly string[] }, resolvedAt: Date): Promise<number>;
  /** A league's findings against one of these Providers about one of these values within its competition (a seed group's, #3398): each pair a competition and a value it now maps. */
  resolveOpenOfLeagueCompetitionValues(question: OfLeagueAtProviders & { competitionValues: readonly { sportLeagueCompetitionId: string; providerValue: string }[] }, resolvedAt: Date): Promise<number>;
  /** A league's findings against a Provider but those about one of `exceptProviderValues`, on any event or none: the players a roster sync still finds. A finding naming no subject always stays open (#2997). */
  resolveOpenOfLeagueExceptValues(question: OfLeagueAtProvider & { exceptProviderValues: readonly string[] }, resolvedAt: Date): Promise<number>;
  /** A league's findings about no event against a Provider, about one of these provider values (#2092, #2621). */
  resolveOpenOfLeagueWithoutEventValues(question: OfLeagueAtProvider & { providerValues: readonly string[] }, resolvedAt: Date): Promise<number>;
  /**
   * A competition's findings about no event against a Provider, but those about one of `exceptProviderValues` (10h.3a, #3398): the
   * group values a seed load still finds unmapped. Another competition's stay open. A finding naming no subject always stays open (#2997).
   */
  resolveOpenOfCompetitionWithoutEventExceptValues(question: OfLeagueAtProvider & { sportLeagueCompetitionId: string; exceptProviderValues: readonly string[] }, resolvedAt: Date): Promise<number>;
  /** A league's findings against a Provider naming one of these Season slots (#2909): the slots a check now passes. */
  resolveOpenOfLeagueSlots(question: OfLeagueAtProvider & { seasonSlotIds: readonly string[] }, resolvedAt: Date): Promise<number>;
  /**
   * A league's findings against a Provider about one provider value (a provider Season), but those
   * naming one of `exceptSeasonSlotIds` (#2442): the slate's slots a check still finds. A finding
   * naming no slot always stays open, the list empty or not: missing data never resolves a
   * finding (#2997).
   */
  resolveOpenOfSeasonValueExceptSlots(question: OfLeagueAtProvider & { providerValue: string; exceptSeasonSlotIds: readonly string[] }, resolvedAt: Date): Promise<number>;
  /** A league's findings against a Provider about an event of this Season, but those about one of `exceptProviderValues` (#2431): the events still unlisted. A finding naming no subject always stays open (#2997). */
  resolveOpenOfSeasonEventsExceptValues(question: OfLeagueAtProvider & { sportLeagueSeasonId: string; exceptProviderValues: readonly string[] }, resolvedAt: Date): Promise<number>;
  /**
   * A league's findings against a Provider about one of the subjects' events and provider values
   * that name another participant than the subject does (#2388): those the subject raised now
   * replaces. None for no subjects.
   */
  resolveOpenMovedSubjects(question: OfLeagueAtProvider & { subjects: readonly ProviderSyncFindingMovedSubject[] }, resolvedAt: Date): Promise<number>;
  /**
   * Gives a league's OPEN findings of the kind against a Provider, about one of these provider
   * values, a new severity, as a sighting (#2355): one statement, and no finding opens. Returns how
   * many changed.
   */
  escalateOpenOfLeagueValues(question: OfLeagueAtProvider & { providerValues: readonly string[] }, severity: ProviderSyncFindingSeverity, seenAt: Date): Promise<number>;
  /**
   * Every finding kept, with its league, event, Provider and changer: most recently seen first.
   * Don't use for: the open findings about given provider values (`findOpenOfLeagueValues`), or one
   * finding (`findById`).
   */
  findAll(): Promise<ProviderSyncFinding[]>;
  /**
   * The OPEN findings of each kind in its league about one of its provider values, as `findAll`
   * gives them, most recently seen first (#2375): one read however many; none for none.
   * Don't use for: the Findings list (`findAll`).
   */
  findOpenOfLeagueValues(questions: readonly ProviderSyncFindingLeagueValues[]): Promise<ProviderSyncFinding[]>;
  /**
   * One finding with its league, event, Provider and changer, for the root admin's finding page and
   * before each status change or action on it.
   * Don't use for: the Findings list (`findAll`).
   */
  findById(id: string): Promise<ProviderSyncFinding | null>;
  /**
   * Sets one finding's status as a root admin, only while it still holds `change.from`, the status
   * they saw (#3022); null when there is no such finding or it no longer holds that status.
   */
  setStatus(id: string, change: ProviderSyncFindingStatusChange): Promise<ProviderSyncFinding | null>;
  /**
   * Deletes up to `limit` findings RESOLVED before `before`; never an OPEN or WAIVED one.
   * Due: retention: findings resolved before the cutoff are deleted.
   */
  deleteResolvedBatchBefore(before: Date, limit: number): Promise<number>;
}
