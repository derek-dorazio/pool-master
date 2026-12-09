import type {
  ProviderSyncFinding,
  ProviderSyncFindingKind,
  ProviderSyncFindingOpened,
  ProviderSyncFindingRaise,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatusChange,
  ProviderSyncKind,
} from '../domain';

/** The OPEN findings of one kind to resolve: every part given narrows it. */
export interface ProviderSyncFindingResolveFilter {
  kind: ProviderSyncFindingKind;
  sportLeagueId?: string;
  /** Null reaches the findings with no event (a league's events sync, #2092). */
  sportEventId?: string | null;
  providerId?: string;
  providerValue?: string;
  syncKind?: ProviderSyncKind;
  /** Any of these provider values (#2069): the feed ids one mapping write named. */
  providerValues?: readonly string[];
  /** Any of these leagues (#2922): the sport leagues a championship year check no longer finds holding it. */
  sportLeagueIds?: readonly string[];
  /** Every league but these (#2070): the leagues a Provider no longer syncs. */
  exceptSportLeagueIds?: readonly string[];
  /** Every value but these (#2223): the feed ids a check still finds. */
  exceptProviderValues?: readonly string[];
  /** Every participant but these (#2347): our own participants a check still finds. */
  exceptParticipantIds?: readonly string[];
  /** Every Season slot but these (#2383): our own slots a check still finds. */
  exceptSeasonSlotIds?: readonly string[];
  /**
   * The findings about one of these events and provider values that name a participant other
   * than the one given, none counting as other (#2388): those a raise naming the new one replaces.
   */
  movedFrom?: ReadonlyArray<{ sportEventId: string; providerValue: string; participantId: string | null }>;
  /** The findings about an event of this Season (#2431): those a Season's events sync checks. */
  sportLeagueSeasonId?: string;
  /** The findings naming this Season slot (18.B): those a Re-settle of it corrects. */
  seasonSlotId?: string;
  /** The findings naming any of these Season slots (#2670): those a contest's settlement no longer waits on. */
  seasonSlotIds?: readonly string[];
  /** The findings naming this cup (#2036): those its crowning settles. */
  cupId?: string;
  /**
   * Only the findings last seen before this moment (18.B): a Re-settle closes what was raised
   * before it began, and a finding raised again while it ran stays open for the next one.
   */
  lastSeenBefore?: Date;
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
   * opens again; a WAIVED one stays waived. Returns the findings that are newly OPEN.
   */
  raise(raises: readonly ProviderSyncFindingRaise[], seenAt: Date): Promise<ProviderSyncFindingOpened[]>;
  /**
   * The provider values of an event's WAIVED findings of one kind, among those given (#2476): the
   * subjects a root admin set aside, which the sync then leaves as the admin left them. One read.
   */
  findWaivedValues(filter: { kind: ProviderSyncFindingKind; sportEventId: string; providerId: string; providerValues: readonly string[] }): Promise<Set<string>>;
  /** How many OPEN findings of this severity a sport league has (#2032): one count. */
  countOpen(filter: { sportLeagueId: string; severity: ProviderSyncFindingSeverity }): Promise<number>;
  /**
   * Resolves, as the system, a league's OPEN WARNING and INFO findings against a Provider, of any
   * kind (#2032): the switch away from it, after which nothing syncs that feed for the league.
   * One statement; returns how many.
   */
  resolveOpenBelowError(filter: { sportLeagueId: string; providerId: string }, resolvedAt: Date): Promise<number>;
  /** The provider values of a league's OPEN findings of the kind against a Provider, among those given (#2032). One read. */
  findOpenLeagueValues(filter: { kind: ProviderSyncFindingKind; sportLeagueId: string; providerId: string; providerValues: readonly string[] }): Promise<Set<string>>;
  /** Resolves the OPEN findings the filter names, as the sync; returns how many. */
  resolveOpen(filter: ProviderSyncFindingResolveFilter, resolvedAt: Date): Promise<number>;
  /**
   * Waives the OPEN findings the filter names as a root admin's own step (#2476): one statement.
   * Returns how many changed.
   */
  waiveOpen(filter: ProviderSyncFindingResolveFilter, change: Omit<ProviderSyncFindingStatusChange, 'status'>): Promise<number>;
  /**
   * Gives the OPEN findings the filter names a new severity, as a sighting (#2355): one statement,
   * and no finding opens. Returns how many changed.
   */
  escalateOpen(filter: ProviderSyncFindingResolveFilter, severity: ProviderSyncFindingSeverity, seenAt: Date): Promise<number>;
  /** Every finding kept, with its league, event, Provider and changer, most recently seen first. */
  findAll(): Promise<ProviderSyncFinding[]>;
  /**
   * The OPEN findings any of the filters names, as `findAll` gives them, most recently seen first
   * (#2375): one read however many filters; none for none.
   */
  findOpen(filters: readonly ProviderSyncFindingResolveFilter[]): Promise<ProviderSyncFinding[]>;
  findById(id: string): Promise<ProviderSyncFinding | null>;
  /** Sets one finding's status as a root admin; null when there is no such finding. */
  setStatus(id: string, change: ProviderSyncFindingStatusChange): Promise<ProviderSyncFinding | null>;
  /** Deletes up to `limit` findings RESOLVED before `before`; never an OPEN or WAIVED one. */
  deleteResolvedBatchBefore(before: Date, limit: number): Promise<number>;
}
