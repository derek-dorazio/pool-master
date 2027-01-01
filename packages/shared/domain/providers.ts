import { type ProviderCode, ProviderGameState, ProviderHealthStatus, ProviderSyncKind, SportEventStatus, type EventGrouping, type ProviderSeasonType } from '@poolmaster/contract';
import { HOUR_MS } from './durations';
import type { ProviderPlace } from './slot-matching';
import type { CalendarWeek } from './calendar-weeks';
import type { SportEventSlotDefinition } from './contest-management-types';
import { eventPlaysOnlyRoundsOfGames } from './event-match-format';
import type { ProviderLeagueWithProvider } from './provider-settings';
import { CURRENT_SPORT_EVENT_STATUSES } from './sport-event-status';

/**
 * The provider's id for an event (#2004): the sync writes one when it creates the event from its
 * provider's schedule. A test event, made by hand on a test slot, has none.
 */
export interface SportEventProviderMapping {
  providerCode: ProviderCode;
  /** The provider's name, read with its code so no reader looks it up. */
  providerName: string;
  /** The provider's own id for the event, as it sends it. */
  externalId: string;
}

/**
 * Where a game league's event is in its provider's schedule (#2182): the provider's code for the
 * league, its id for the event's Season, and the places of the event's Season slots (postseason
 * round 3), as the league's slot mappings name them. A feed job asks the provider for these
 * games, so no provider event id is built or parsed for them. A slot with no place (a CFP round, a
 * bowl) asks for none: such an event is read as its whole Season, where the provider can (10h.2d).
 */
export interface ProviderEventScope {
  /**
   * The provider league the event's league syncs from, with its provider, as the scope's own read
   * joined them (#3383): the rows every read of the event works for.
   */
  providerLeague: ProviderLeagueWithProvider;
  providerSeasonId: string | null;
  /**
   * The place of each of the event's Season slots a SEASON_PLACE or PROVIDER_CODE mapping names,
   * under the league's selected provider mapping (#2182, #2442): what its games are read by, and the
   * slot (and so the round) a placed game is in (#2341). Empty for an event placed by name or window.
   */
  slotPlaces: ReadonlyArray<{ seasonSlotId: string; place: ProviderPlace }>;
  /**
   * The season types the league's selected provider mapping's SEASON_PLACE mappings name (#2442):
   * the only ones a read of the event's games asks the provider for. Empty for a league whose
   * mappings name none.
   */
  seasonTypes: readonly ProviderSeasonType[];
  /**
   * Each of the event's Season slots the league's selected provider mapping matches by CALENDAR_WEEK
   * (#2142), with its week by the one global rule (`calendarWeek`), once its competition's first game
   * is read (26.4d): a rating window's week event, whose games are the week's regular-season games,
   * read by its week and placed in its slot by their start. Empty for an event playing no such slot.
   */
  weeks: ReadonlyArray<{ seasonSlotId: string; week: CalendarWeek }>;
  /**
   * Each of the event's Season slots the league's selected provider mapping places by date window
   * (DATE_WINDOW, #2241), with the window set on it: a game the feed names no place for, starting
   * in the window, is in its slot (a tournament's group matchday). A slot with no window yet is not
   * listed. Empty for an event playing no such slot.
   */
  windows: ReadonlyArray<{ seasonSlotId: string; window: ProviderDateSpan }>;
  /** How the event's competition groups its slots into events (10h-1b): an event per slot is read by its places. */
  eventGrouping: EventGrouping;
  /**
   * Where the event plays Season slots the league's selected provider mapping places by date window
   * (DATE_WINDOW, #2155): the span of those slots' windows, from the earliest start to the latest
   * end, which a provider whose feed names no place for these games reads them by. `span` is null
   * while none of them has a window yet, and such an event reads nothing. Null for an event playing
   * no such slot.
   */
  dateWindow: { span: ProviderDateSpan | null } | null;
  /**
   * The provider's id for each of the event's own Games at the mapping its sync of the kind reads
   * (#3288): what cuts a document holding a whole Season's games to this event's. A game none of the
   * event's Games holds an id for is not the event's. Empty for an event with no Game mapped there.
   */
  gameExternalIds: readonly string[];
}

/** A span of time a provider's games are read in: from `startsAt`, inclusive, to `endsAt`, exclusive. */
export interface ProviderDateSpan {
  startsAt: Date;
  endsAt: Date;
}

/** An event's id at a provider, as the provider adapters key it: the provider's code and the event's id. */
export interface ProviderEventRef {
  providerCode: ProviderCode;
  externalId: string;
}

/**
 * Where a synced event is read at its provider (#2338): the provider, and the event's own id there
 * when the provider's id names it (a golf tournament, a Formula 1 weekend). A game league's event
 * has none: it is read by its Season's provider id and its slots' codes (`ProviderEventScope`).
 */
export interface EventFeedRef {
  providerCode: ProviderCode;
  externalId: string | null;
}

/**
 * Where the event is read by its sport league's sync of `kind` (#2004, #2338, #3288,
 * domain-model-concepts §1 *The sync owns events*): undefined for an event no provider syncs (a
 * test event, or a league no provider syncs) and for a kind its league does not sync. Each kind
 * reads its own provider. An event the provider names keeps its id there; one found by its Season
 * slots has none.
 */
export function eventFeedRef(event: {
  providerMappings: readonly SportEventProviderMapping[];
  kindSyncProviders: readonly { syncKind: ProviderSyncKind; providerCode: ProviderCode }[];
}, kind: ProviderSyncKind): EventFeedRef | undefined {
  const providerCode = event.kindSyncProviders.find((each) => each.syncKind === kind)?.providerCode;
  if (providerCode === undefined) return undefined;
  const mapping = event.providerMappings.find((each) => each.providerCode === providerCode);
  return { providerCode, externalId: mapping?.externalId ?? null };
}

/**
 * The id a sync of the event asks its provider by (#2338): the event's own id there, or, for an
 * event found by its Season slots, its Season's provider id, which its slots' codes are read
 * under, or, when its slots have no code, the whole Season (10h.2d). Null when it has neither, so
 * nothing can read it.
 */
export function feedEventIdOf(ref: EventFeedRef, scope: Pick<ProviderEventScope, 'providerSeasonId'> | null): string | null {
  if (ref.externalId !== null) return ref.externalId;
  return scope === null ? null : scope.providerSeasonId;
}

/** The sync kinds one event runs: its FIELD and its SCORES; a league's EVENTS is synced by league. */
export const EVENT_SYNC_KINDS = [ProviderSyncKind.FIELD, ProviderSyncKind.SCORES] as const;
export type EventSyncKind = (typeof EVENT_SYNC_KINDS)[number];

/**
 * The statuses an event's field loads in before play (#431): a draft, before release (a loaded
 * field is a release check), or a released event not yet started.
 */
const PRE_PLAY_FIELD_SYNC_STATUSES = [SportEventStatus.DRAFT, SportEventStatus.SCHEDULED] as const;

/** The statuses an event's field syncs in: before play, in play, and once completed (within its correction window). */
const FIELD_SYNC_STATUSES: readonly SportEventStatus[] = [...PRE_PLAY_FIELD_SYNC_STATUSES, SportEventStatus.IN_PROGRESS, SportEventStatus.COMPLETED];

/**
 * Whether an event takes its feed's scores at `now`: the one rule for the score publisher, the
 * feed's result write and Sync now. Scheduled, since the feed's first score is what starts an event
 * (#2013, #2618); in progress; completed, within its provider's correction window (#2640), so a
 * correction after its slots settled is stored and raised (RESULT_CHANGED_AFTER_SETTLEMENT); and a
 * draft that plays only rounds of games (`eventPlaysOnlyRoundsOfGames`, #3278), whose pairings are
 * the feed's own games: its slots follow its Games while it stays a draft, so a week a rating
 * window reads completes. A draft with a knockout round or a field slot takes none until released.
 * A completed event that still holds a Game not decided (`isMatchDecided`) takes them past its
 * window too (#3786): the window answers whether a finished result may still change, not whether
 * a game is still to be played, so a game called off and played after its week completed has its
 * final taken (and a settled slot's Re-settle raised, #3766). It reopens neither event nor slot.
 */
export function eventTakesScores(event: {
  status: SportEventStatus;
  slotDefinitions: readonly Pick<SportEventSlotDefinition, 'matchFormat' | 'kindDefinition'>[];
  /** When it is over by (`sportEventEndsBy`): a day-only end counts to the end of its local day. */
  endsBy?: Date;
  syncCorrectionHours?: number;
  /** Whether a Game of it is not decided (`isMatchDecided`): the feed still has its result to state (#3786). */
  holdsUndecidedGame: boolean;
}, now: Date): boolean {
  if (CURRENT_SPORT_EVENT_STATUSES.includes(event.status)) return true;
  if (event.status === SportEventStatus.DRAFT) return eventPlaysOnlyRoundsOfGames(event);
  return event.status === SportEventStatus.COMPLETED && (event.holdsUndecidedGame || withinCorrectionWindow(event, now));
}

/**
 * Whether a root admin may enter a result on an event (#3798): the question `eventTakesScores`
 * answers for the feed, asked for a root admin's correction. The feed's correction window bounds
 * how long the feed's late values are taken, not a root admin's deliberate correction (§17 *A fed
 * value and an admin's override*), so a completed event takes one at any time; a closed
 * championship year is what refuses it (`CHAMPIONSHIP_YEAR_CLOSED`). A draft takes one only as
 * it takes the feed's (a draft that plays only rounds of games, #3278), and a cancelled event none.
 */
export function eventTakesAdminResults(event: {
  status: SportEventStatus;
  slotDefinitions: readonly Pick<SportEventSlotDefinition, 'matchFormat' | 'kindDefinition'>[];
}): boolean {
  if (event.status === SportEventStatus.DRAFT) return eventPlaysOnlyRoundsOfGames(event);
  return event.status !== SportEventStatus.CANCELLED;
}

/**
 * The sync kinds a root admin can run on an event now (#2234): only kinds a provider syncs it by
 * (`kindSyncProviders`: none for a league no provider syncs, and for a test event only the kinds
 * loaded as documents, #3290); its FIELD while it is a draft, scheduled
 * or in play, and once completed only within its correction window (#2357): until
 * `syncCorrectionHours` after its end, since a field sync writes Season facts from the feed's
 * current state and must not rewrite an old event's; and its SCORES while it takes them
 * (`eventTakesScores`, which a draft that plays only rounds of games does, #3278). A
 * completed event with no stored end has no window to be within.
 */
export function eventSyncKindsOf(event: {
  status: SportEventStatus;
  slotDefinitions: readonly Pick<SportEventSlotDefinition, 'matchFormat' | 'kindDefinition'>[];
  /** When it is over by (`sportEventEndsBy`): a day-only end counts to the end of its local day. */
  endsBy?: Date;
  /** The provider each kind it takes is synced from: a test event only the kinds loaded as documents (#3290). */
  kindSyncProviders: readonly { syncKind: ProviderSyncKind }[];
  syncCorrectionHours?: number;
  /** Whether a Game of it is not decided, so its SCORES are still taken (`eventTakesScores`, #3786). */
  holdsUndecidedGame: boolean;
}, now: Date): EventSyncKind[] {
  return EVENT_SYNC_KINDS.filter((kind) => event.kindSyncProviders.some((each) => each.syncKind === kind) && (kind === ProviderSyncKind.SCORES
    ? eventTakesScores(event, now)
    : FIELD_SYNC_STATUSES.includes(event.status) && (event.status !== SportEventStatus.COMPLETED || withinCorrectionWindow(event, now))));
}

/**
 * Whether a completed event is still within its provider's correction window at `now` (#2357),
 * counted from when it is over by (`endsBy`, #3570), so a day-only end's window closes
 * `syncCorrectionHours` after the end of its last local day, not after 00:00 UTC of it.
 */
function withinCorrectionWindow(event: { endsBy?: Date; syncCorrectionHours?: number }, now: Date): boolean {
  if (event.endsBy === undefined || event.syncCorrectionHours === undefined) return false;
  return event.endsBy.getTime() >= correctionWindowOpensAt(event.syncCorrectionHours, now).getTime();
}

/**
 * The earliest end a completed event can have and still be within its provider's correction
 * window at `now` (#2357, #3523): `syncCorrectionHours` before `now`. A read of the events still
 * taking corrections bounds itself by it, by the same rule `eventTakesScores` goes by.
 */
export function correctionWindowOpensAt(syncCorrectionHours: number, now: Date): Date {
  return new Date(now.getTime() - syncCorrectionHours * HOUR_MS);
}

/**
 * Whether an event's details come from its provider's sync (domain-model-concepts §1 *The sync owns events*): its
 * sport league's events are synced by a provider (`syncProviderCode`, set only then, #2338), and for a
 * test event only by one that names our keys, which loads its documents (#3290), whether the
 * provider names the event by an id of its own or it is found by its Season slots. The provider
 * wins over an admin's edit to such an event's name, venue and dates (`rules/architecture-rules.md`
 * §4 *A live provider sync is the source of its league's events*), so the admin pages show them
 * read-only.
 */
export function isProviderSyncedEvent(event: { syncProviderCode?: ProviderCode }): boolean {
  return event.syncProviderCode !== undefined;
}

/**
 * The name of the provider an event is synced from (#1999): its sport league's sync provider, for
 * an event that provider syncs (`isProviderSyncedEvent`); null for a test event.
 */
export function eventProviderNameOf(event: { syncProviderCode?: ProviderCode; syncProviderName?: string }): string | null {
  return isProviderSyncedEvent(event) ? event.syncProviderName ?? null : null;
}

/** How many of a Provider's sync runs finished in a window, and how many of those failed. */
export interface ProviderSyncRunCounts {
  /** The Provider row. */
  providerId: string;
  finished: number;
  failed: number;
}

/**
 * A Provider's health from its own sync runs (#1999), never from a live call: no finished run in
 * the window is unknown (null); none failed is HEALTHY, all failed is DOWN, and some failed is
 * DEGRADED. The error rate is the failed share.
 */
export function providerHealthOfRuns(counts: Pick<ProviderSyncRunCounts, 'finished' | 'failed'> | undefined): {
  status: ProviderHealthStatus | null;
  errorRate: number | null;
} {
  if (counts === undefined || counts.finished === 0) return { status: null, errorRate: null };
  const errorRate = counts.failed / counts.finished;
  const status = counts.failed === 0
    ? ProviderHealthStatus.HEALTHY
    : counts.failed === counts.finished ? ProviderHealthStatus.DOWN : ProviderHealthStatus.DEGRADED;
  return { status, errorRate };
}

/** The states of a provider's game that carry a score. */
export const SCORED_STATES: ReadonlySet<ProviderGameState> = new Set([ProviderGameState.FINAL, ProviderGameState.IN_PROGRESS]);

/**
 * The syncs that send a sport league's participants (#3285): an event's field, a Season's teams
 * with its events, and the roster's players. Each writes a participant's name, nationality and
 * status as its feed states them, under the participants' own row locks, as nothing else is
 * common to the three.
 */
export const PARTICIPANT_SYNC_KINDS = [ProviderSyncKind.FIELD, ProviderSyncKind.EVENTS, ProviderSyncKind.ROSTER] as const;
