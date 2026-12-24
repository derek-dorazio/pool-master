/**
 * SportEventService — the SportEvent operation set (#236): list, read, create, update and
 * delete one event. Before #236 this was split between `listEvents` here and eleven
 * golf-named operations over the same rows in `GolfTournamentService`.
 *
 * An event is one sport league's, in one of its Seasons (#2003, #2010). Its sport comes from
 * the sport league, never from the caller. Creation is where the sport matters: golf seeds four rounds (or the rounds its
 * provider schedule implies) and six default tiers. Any other sport is refused with 422
 * rather than created as if it were golf.
 *
 * Every event is created `DRAFT` and hidden from commissioners until an admin releases it
 * (#431). Status changes, the release included, go through `EventLifecycleService`, the one
 * path that also activates and settles the event's contests; `releaseEvent` here only checks
 * the event is ready first.
 */

import { testDataSourceOf } from './test-data-source';
import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { CdnInvalidator } from '../../core/cdn-invalidator';
import { PublicReadPath } from '../../core/public-cache';
import type {
  AdminOverrideRepository,
  ContestConfigTemplateRepository,
  ContestRepository,
  SportEventCreate,
  SportEventRoundSchedule,
  SportEventRepository,
  SportEventEdit,
  SportEventFactValues,
  SportLeagueRepository,
  SportLeagueSeasonRepository,
  SportRepository,
  ScopeLocks,
  SyncedSlotsRecord,
  UnitOfWork,
} from '@poolmaster/shared/db';
import {
  AdminOverrideLockScope,
  AdminOverrideFact,
  type ProviderCode,
  type AutoReleaseCheck,
  AutoReleaseCheckOutcome,
  eventDatesFromSlots,
  type StartPrecision,
  type StartWithPrecision,
  testEventSlotRefusal,
  type TestEventSlotRefusal,
  eventPlaysMatches,
  eventSportDefinition,
  isProviderSyncedEvent,
  isWithinAutoReleaseWindow,
  nextSlotToStart,
  pairingNeedsSeeds,
  isRoundlessPostseason,
  matchProviderSlots,
  placePlaysByBracket,
  placeSlotsByName,
  type ProviderSlotPlay,
  type ProviderSession,
  type SessionRound,
  sessionRounds,
  NO_PLAYED_SESSIONS,
  slotNeedsDates,
  SlotWindowStatus,
  ReleaseAttemptOutcome,
  type ReleaseAttemptResult,
  ReleaseAttemptSkipReason,
  type ReleaseCheck,
  SeasonSlotStatus,
  takesAnEvent,
  type ReleaseCheckKey,
  type Sport,
  type SportEvent,
  SportEventStatus,
  type ContestType,
  type SportLeague,
  type SportEventTierSlot,
  tierSetSlotOf,
  type SportLeagueSeasonSlot,
  eventGroupOf,
  providerEventGroupOf,
  slotDatesChange,
  playKeepingTimedStart,
  timedStartCodes,
  withTimedStart,
  type ProviderTimedStart,
  sportVocabulary,
  type SlotNamePattern,
  type SyncSeasonSlot,
  EventGrouping,
  ProviderEventIdKind,
  MatchFormat,
  type CompetitionFormat,
  samePlace,
  SlotProviderMatchType,
  type ProviderPlace,
  TierSetKind,
  eventNameSourceOf,
  EVENT_FACT_SYNC_KINDS,
  type HandEntryState,
  EventNameSetBy,
  type StandingAdminOverride,
  hasSportEventStarted,
  hasSeasonSlotStarted,
  isTierSetEditable,
  areEventSeedsLocked,
  sportEventStatusStepsOfSlots,
  type EventReleaseConsequence,
  type TestDataFactSource,
  onlyOne,
  type ProviderSyncKind,
} from '@poolmaster/shared/domain';
import { SportEventError } from './errors';
import type { EventFactAdmin, EventFactEntries } from './event-fact-entries';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { standingOverridesToWrite } from '../admin-overrides/scope-locks';
import { fedSlotStarts, type FedSlotStart, type FedSlotStarts } from './season-slot-start-service';
import { AutoWriteDecision, decideAutoWrite, type AutoWriteOutcome } from '../admin-overrides/decide-auto-write';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../admin-overrides/fact-policies';
import { EventWrite, type EventDerivations } from './event-derivations';
import { describeFailedReleaseCheck, evaluateReleaseChecks, failedReleaseChecks, manualReleaseBlockers } from './release-checks';
import type { EventLifecycleService, SportEventStatusTransitionActor } from './event-lifecycle-service';
import type { BracketSeatService } from './bracket-seat-service';
import type { SportEventBracketService } from './sport-event-bracket-service';
import { dailyRoundSchedule, roundsInSlots, slotRoundSchedule, statedRoundCountOf, statedRoundsFitSlots, type SportEventRoundService } from './sport-event-round-service';
import type { SportEventTierService } from './sport-event-tier-service';
import type { RescheduleNoticeGap } from './reschedule-notice-gap';
import { DISCARD_BACKGROUND_JOB, NO_JOBS_FOR_WRITE, QueuesJobs, type BackgroundJobAnswer } from '../background-jobs';
import { DomainEventType, type DomainEvents } from '../domain-events';

/**
 * What only a root admin reads of an event: its release readiness and whether it can be deleted.
 * Five more queries per read, so they are counted for a root admin only (#1198); the contest
 * count spans every league, which a commissioner must never see.
 */
export interface SportEventAdminCounts {
  /** Active participants with no tier: a DRAFT event can't be released while any remain. */
  untieredParticipantCount: number;
  /** Active participants with no price: a DRAFT event can't be released while any remain (#93). */
  unpricedParticipantCount: number;
  /** Labels of the tiers no active participant is in, in tier order: a DRAFT event can't be released while any remain. */
  emptyTierNumbers: number[];
  contestCount: number;
}

/** An event with the counts every reader needs, and a root admin's own counts when asked for. */
export interface SportEventSummary {
  event: SportEvent;
  participantCount: number;
  /** Tiers in its tier-set slot's set (#2044). */
  tierCount: number;
  /** How many of the field each of those tiers holds, in tier order (#2107); empty with no tiers. */
  tierSizes: number[];
  /**
   * Its tier-set slot (#2044), whose set its tiers, prices and lock are today; null for
   * an event covering no slot.
   */
  tierSetSlot: SportEventTierSlot | null;
  /**
   * Every slot holding a tier set (#2044, `chooseTierSetSlots`), in play order, the tier-set slot
   * first, each with its tier count; empty for an event covering no slot.
   */
  /**
   * Each slot's sets in play order (#2044): its team sets, then its player sets (#2054), each player
   * set with how many players each of its tiers holds (`tierSizes`, largest first); a team set's
   * sizes are the event's own (`tierSizes`) for its tier-set slot, so it carries none.
   */
  tierSets: Array<{ slot: SportEventTierSlot; setKind: TierSetKind; tierCount: number; tierSizes: number[] | null }>;
  /** The Season slots it covers (#2004), in play order; empty for an event with none yet. */
  slots: SportLeagueSeasonSlot[];
  /** The contest types its sport league's active templates offer, in the league's order (#2020). */
  offeredContestTypes: ContestType[];
  /** Null unless the read asked for them: see `SportEventAdminCounts`. */
  adminCounts: SportEventAdminCounts | null;
  /**
   * A DRAFT event's ready checks (#1823), on a root admin's read of the one event only: absent on
   * lists (its bracket check reads each event's bracket), on an admin action's answer (the page
   * reads the event again) and for a released event.
   */
  releaseChecks?: ReleaseCheck[];
  /**
   * What a root admin's release of the event does (#3300), beside its ready checks: null when it
   * may not be released (not a draft, or a check that holds every release fails), and absent where
   * the checks are.
   */
  releaseConsequence?: EventReleaseConsequence | null;
  /**
   * Who sets the event's own name (#3285; `eventNameSourceOf`), on a root admin's read of the one
   * event only: a correction of the name is offered where the feed sets it. Absent where the
   * release checks are, and null for an event that covers no slot.
   */
  nameSetBy?: EventNameSetBy | null;
}

/** What a root admin's release did: the event released and its consequence, as the event read offered it. */
export interface SportEventReleaseResult {
  sportEventId: string;
  consequence: EventReleaseConsequence;
}

/** An event summary with the root admin's counts filled in. */
export type SportEventAdminSummary = SportEventSummary & { adminCounts: SportEventAdminCounts };

/** What an event list names (#2983): one Season, one sport league, or a sport's events a contest can be made on now (#3142). */
export interface SportEventListRequest {
  sport?: Sport;
  sportLeagueId?: string;
  sportLeagueSeasonId?: string;
}

/** A test event (#2004): made by hand on a free test slot of its league's current Season. */
export interface CreateSportEventInput {
  /** The test slots it covers, in one Season; their Season and league are the event's, and their dates the event's. */
  seasonSlotIds: readonly string[];
  name: string;
  venue?: string;
  location?: string;
  /** How many rounds an event on one slot plays in it; with several slots, one round in each. Defaults to 1. */
  rounds?: number;
  autoLifecycleEnabled?: boolean;
}

export interface ProviderEventDetail {
  /**
   * What the provider's id for it names (#2338). A Season's slate names none of our events: its
   * events are found by their Season slots, and no event holds its id.
   */
  idKind: ProviderEventIdKind;
  /**
   * The feed's own name for one of our events (a tournament, a Grand Prix weekend); null for a
   * Season's slate, whose events are named by their competitions or their slots' plays (#2442).
   */
  name: string | null;
  venue: string | null;
  /** Where it is played, as its adapter maps the feed's (#3710); null where the feed states none. */
  location: string | null;
  startDate: Date;
  /** Its end with its precision (#3570); null where the provider states none. */
  end: StartWithPrecision | null;
  /** The places its games are in, by the provider's code (#2005). */
  providerSlots: readonly ProviderSlotPlay[];
  /**
   * The event's sessions, where its provider lists them (a Formula 1 weekend, #2045): the event
   * plays those of its league's session types as Rounds, one each. Left out where the provider
   * lists none.
   */
  sessions?: readonly ProviderSession[];
  /**
   * How many rounds the provider lists for it (a golf tournament's), where it lists them: a field's
   * round count (#2355). Left out where it lists none.
   */
  rounds?: number;
  /** How it is decided, where its provider names it (#2430); left out where it names none. */
  format?: CompetitionFormat;
}

/**
 * Why a provider Season import left a provider event alone: it is linked already, it has started,
 * its games matched no slot, no template lists a slot they matched, those slots have an event, or
 * it lists sessions and none is scheduled of a type its league plays (#2045), or a field plays it
 * and its feed lists no rounds or sessions yet (#2355), so it is made once the feed lists them,
 * or its format is not one its league's provider scores (#2430), so it is never offered, or it is
 * a Season's slate whose games reach a competition with no name and plays the feed names none of
 * (#2442): the model names a slate's events (`SportLeagueCompetition.name`), so nothing is made,
 * or it would play several head-to-head slots, a round in each, and its feed states another round
 * count (#3653): raised as EVENT_ROUNDS_MISMATCH, never reconciled.
 */
export type ProviderEventSkipReason = 'ALREADY_LINKED' | 'ALREADY_STARTED' | 'NO_SLOT' | 'NO_TEMPLATE' | 'SLOT_TAKEN' | 'NO_PLAYED_SESSION' | 'NO_ROUNDS_LISTED' | 'FORMAT_NOT_SCORED' | 'NO_EVENT_NAME' | 'SLOT_FINISHED' | 'ROUND_COUNT_MISMATCH';

/** What a provider Season import (#385, #2003, #2005) created, what it left alone and why, and the codes it could not place. */
/**
 * The name the model gives a synced event (`syncedEventName`): a proper name, or null for a week
 * event, whose shown name is worked out when read (#2314).
 */
export interface ModelEventName {
  name: string | null;
}

/** One Season slot a sync check reads (#2909): its id, and whether the check finds it wanting. */
export interface SlotCheck {
  seasonSlotId: string;
  failing: boolean;
}

export interface ProviderSeasonImport {
  created: SportEventAdminSummary[];
  /** Each provider event left alone, with the feed's name for it (null for a Season's slate, #2442). */
  skipped: Array<{ externalId: string; name: string | null; reason: ProviderEventSkipReason }>;
  /** Each provider event skipped as ROUND_COUNT_MISMATCH (#3653): the count its feed states, and the head-to-head slots it would play, a round in each. */
  roundCountMismatches: Array<{ externalId: string; name: string | null; stated: number; slots: number }>;
  /**
   * Each provider event whose format its league's provider does not score (#2430): those left
   * alone for it, and any already made whose feed now names an unscored format.
   */
  unscoredFormats: Array<{ externalId: string; name: string | null; format: CompetitionFormat; linked: boolean }>;
  /**
   * Each place no slot mapping includes, once, with the feed's name of an event whose games are in
   * it (null where a Season's slate carries them, which the feed names none of our events by, #2442).
   */
  unmatched: Array<{ place: ProviderPlace; eventName: string | null }>;
  /** Each place the slot mappings placed games in on a synced slot, with the feed's name of the event they are in (#2012), as `unmatched`: a test slot's play is left out, its dates not bound to the Season (#3290). */
  placed: Array<ProviderSlotPlay & { eventName: string | null }>;
  /** Each game with no place no slot confirms or seats, with its event's feed name as `unmatched`: not synced (#2012, #2349). */
  unplaced: Array<ProviderSlotPlay & { eventName: string | null }>;
  /** Each confirmed game a seated playoff slot would also take: kept where it was confirmed, and reported (#2349). */
  conflicted: Array<ProviderSlotPlay & { eventName: string | null }>;
  /**
   * The Season's slots placed by date window, each with whether it still needs its dates after this
   * import (#2012, #1924, #2909); null when the Season has no slot placed by date window.
   */
  slotsNeedingDates: SlotCheck[] | null;
  /**
   * The Season's slots whose competition names a conference, each with whether no team holds that
   * conference in the Season yet (#2052, #2909), so it places no game; null when no slot's
   * competition names a conference.
   */
  slotsWithoutConferenceTeams: SlotCheck[] | null;
  /**
   * Each tournament name no NAME_PATTERN mapping placed (#2011), once per normalized name: matched
   * by none, ambiguous (more than one slot, or a slot another tournament already has), or matched
   * to a slot whose competition the Season lacks.
   */
  unplacedNames: Array<{ normalizedName: string; name: string; reason: 'UNMATCHED' | 'AMBIGUOUS' | 'SEASON_COMPETITION_MISSING' }>;
  /**
   * The name the model gives each of the Season's events (`syncedEventName`), by event id: a
   * provider event whose games reach several competitions (#2154) or slots (#2182) names none of
   * them, so these events keep their competition's or slot's name rather than the provider
   * event's, and a week event keeps none (#2314).
   */
  eventNames: ReadonlyMap<string, ModelEventName>;
  /**
   * The Season's events a slate reached by their slots (#2338), by event id, with the slate's id:
   * they hold no provider event id, so they are kept current by these.
   */
  slateEvents: ReadonlyMap<string, string>;
  /**
   * The COMPLETED slots the feed still places a game in outside their dates (#2351), each with its
   * event: the slot keeps its dates, and raises its own SLOT_CHANGED_AFTER_COMPLETED (#2347).
   */
  changedAfterCompleted: Array<{ sportEventId: string; seasonSlotId: string }>;
  /**
   * What the feed's starts did to the root admins' start fills they met (#3498): the replaced
   * fills to flag, the closed ones whose findings resolve, and each one met for the sync's rows.
   */
  slotStartFills: Pick<FedSlotStarts<ProviderSlotPlay>, 'flags' | 'closedOverrideIds' | 'met'>;
  /**
   * The Season slots a slate's games reached whose event the model cannot name (#2442), each with
   * the slate's id: skipped as NO_EVENT_NAME, and raised as EVENT_NAME_MISSING.
   */
  unnamedSlots: Array<{ seasonSlotId: string; externalId: string }>;
  /**
   * The finished slots no event plays that a provider event would have taken (#3505), each once with
   * the provider event's id: a finished slot is final, so no event is made on it (the provider event
   * is skipped as SLOT_FINISHED when it takes nothing else), and each raises
   * EVENT_LISTED_FOR_FINISHED_SLOT.
   */
  finishedSlotsListed: Array<{ seasonSlotId: string; externalId: string }>;
}

/** A covered event its feed no longer lists (#2431), by our id and the provider's, and whether it has started. */
export interface CoveredEventUnlisted {
  sportEventId: string;
  externalId: string;
  started: boolean;
}

/** One synced event whose details its provider changed, and which details (#1727). */
export interface ProviderEventDetailsChange {
  sportEventId: string;
  externalId: string;
  /** The event's name before the write; null for an event the model names (#2314). */
  name: string | null;
  changed: ReadonlyArray<keyof Pick<SportEventEdit, 'name' | 'venue' | 'location' | 'startDate' | 'end' | 'format'>>;
  /** The changed details as they were, and as written (#3283): the sync's change row. */
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  /** The start moved again within the gap after members were told of an earlier move: no email went (#1735). */
  membersToldRecently: boolean;
}

/** What a sync's keeping of its events current wrote, and which events' held-back starts may have settled (#1735, #3150). */
export interface ProviderEventsKeptCurrent {
  changes: ProviderEventDetailsChange[];
  /** The linked events the feed listed whose details it left as they were (#3283). */
  unchanged: Array<{ sportEventId: string; externalId: string; name: string | null }>;
  settledStartEventIds: string[];
  /**
   * Each listed event whose feed states a round count (#3653): ADDED where its new rounds were
   * added before it started, else AGREES or MISMATCH (`statedRoundCountOf`), with the count stated
   * and the rounds it held before that are not called off (#3679).
   */
  roundCounts: Array<{ sportEventId: string; externalId: string; name: string | null; outcome: 'AGREES' | 'ADDED' | 'MISMATCH'; stated: number; held: number }>;
}

/** Whether members were last told of a move to a start other than the event's (#1735): never told is not. */
function isToldOtherStart(toldStart: Date | undefined, event: Pick<SportEvent, 'startDate'>): boolean {
  return toldStart !== undefined && toldStart.getTime() !== event.startDate.getTime();
}

/**
 * Which of a synced event's details its provider may still change, by status (#1727): every one
 * before play, only the name, venue, location and end while it is under way (a rain delay moves the end, never
 * the start that already happened), and none once it is over.
 */
const PROVIDER_DETAILS_BY_STATUS: Readonly<Record<SportEventStatus, ReadonlyArray<ProviderEventDetailsChange['changed'][number]>>> = {
  [SportEventStatus.DRAFT]: ['name', 'venue', 'location', 'startDate', 'end', 'format'],
  [SportEventStatus.SCHEDULED]: ['name', 'venue', 'location', 'startDate', 'end', 'format'],
  [SportEventStatus.IN_PROGRESS]: ['name', 'venue', 'location', 'end', 'format'],
  [SportEventStatus.COMPLETED]: [],
  [SportEventStatus.CANCELLED]: [],
};

/** Every detail the events sync keeps current, in the order its change rows list them. */
const PROVIDER_DETAIL_FIELDS = ['name', 'venue', 'location', 'startDate', 'end', 'format'] as const satisfies ReadonlyArray<ProviderEventDetailsChange['changed'][number]>;

/** An event's own facts a root admin may correct (#3285, #3710): its name, venue and location. */
const EVENT_OWN_FACTS = [AdminOverrideFact.EVENT_NAME, AdminOverrideFact.EVENT_VENUE, AdminOverrideFact.EVENT_LOCATION] as const;
type EventOwnFact = (typeof EVENT_OWN_FACTS)[number];

/**
 * The feed's own name, venue and location for a linked event (#3285, #3710): its name undefined where the model
 * names the event (`eventNameSourceOf`), so no override of it is ever decided; null where the feed
 * sends none this run.
 */
interface FedEventFacts {
  name: string | null | undefined;
  venue: string | null;
  location: string | null;
}

/**
 * The feed's value of one of an event's own facts decided against its standing override
 * (`decideAutoWrite`): the value to write, or null where none is written. A feed that sends no value
 * leaves the stored one as it is.
 */
function decideEventFact(fact: EventOwnFact, standing: readonly StandingAdminOverride[], stored: string | null, incoming: string | null): { column: EventFactColumn; override: StandingAdminOverride | null; outcome: AutoWriteOutcome; writes: string | null } {
  const override = standing.find((each) => each.fact === fact) ?? null;
  const outcome = decideAutoWrite(ADMIN_OVERRIDE_FACT_POLICIES[fact], override, stored, incoming);
  const writes = outcome.decision === AutoWriteDecision.CLOSE_ENTRY_AND_WRITE || (outcome.decision === AutoWriteDecision.WRITE && incoming !== stored) ? incoming : null;
  return { column: eventFactColumnOf(fact), override, outcome, writes };
}

type EventFactColumn = 'name' | 'venue' | 'location';

/** The event's column one of its own facts is. */
function eventFactColumnOf(fact: EventOwnFact): EventFactColumn {
  switch (fact) {
    case AdminOverrideFact.EVENT_NAME: return 'name';
    case AdminOverrideFact.EVENT_VENUE: return 'venue';
    case AdminOverrideFact.EVENT_LOCATION: return 'location';
  }
}

/** A Prisma unique violation's target, or null. Duck-typed so the service does not depend on the Prisma client. */
function uniqueViolationTarget(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const { code, meta } = error as { code?: unknown; meta?: { target?: unknown } };
  return code === 'P2002' ? JSON.stringify(meta?.target ?? '') : null;
}

/** The database refusing a second event on one Season slot (#2004): the slot's unique key. */
function isSlotConflict(error: unknown): boolean {
  const target = uniqueViolationTarget(error);
  return target !== null && (target.includes('sport_league_season_competition_slot_id') || target.includes('sportLeagueSeasonCompetitionSlotId') || target.includes('sport_event_slots_season_slot_key'));
}

export interface SportEventServiceDeps {
  sportEvents: SportEventRepository;
  /**
   * The events sync's linked events, locked together in id order before any is written (#3005,
   * architecture-rules §5): each one's update then reads its standing overrides under that lock.
   * A root admin's edit takes its event's lock before it reads the event it decides on, since the
   * edit ends by moving its results version (#3113).
   */
  scopeLocks: Pick<ScopeLocks, 'lockEach' | 'lock'>;
  /** A root admin's edit of an event's own name and venue, through their one entry (#3285). */
  eventFacts: Pick<EventFactEntries, 'enter' | 'nameSourceOf'>;
  /**
   * The standing overrides the events sync meets: the events' own name and venue (#3285), and the
   * root admins' start fills of the Season's slots, read under the Season's lock (#3498).
   */
  overrides: Pick<AdminOverrideRepository, 'standingOverridesToWrite' | 'standingOverridesOf'>;
  /** Where the overrides the events sync flags or closes are told (#3285). */
  findings: Pick<ProviderSyncFindingService, 'raiseOverrideFlags' | 'resolveOfClosedOverrides'>;
  /**
   * One event's update as a step of the events sync's unit of work (#3069, #3005): a domain rule's
   * refusal of one event undoes that event's writes alone (`runOrUndo`), and the sync carries on
   * with the rest in the Season's one unit.
   */
  unitOfWork: Pick<UnitOfWork, 'runOrUndo'>;
  /** What a create, a release, a switch-on or the events sync moves in each event, derived in the write's unit of work (#3111). */
  derivations: Pick<EventDerivations, 'afterWrite' | 'afterResults' | 'writeAndDerive'>;
  sportLeagues: SportLeagueRepository;
  sports: SportRepository;
  /** The contest types each event's sport league offers: its active templates' (#2020). */
  templates: Pick<ContestConfigTemplateRepository, 'findOfferedContestTypes'>;
  /** The Season slot a test event is made on (#2004). */
  seasons: Pick<SportLeagueSeasonRepository, 'findSlotsByIds' | 'findSyncSlots' | 'findTestSyncSlots' | 'findSlotNamePatterns' | 'findPlayedSessions' | 'findScoredFormats' | 'linkNameMatchedSlots' | 'recordSyncedSlots' | 'findSlotStartTargets'>;
  rounds: SportEventRoundService;
  tiers: SportEventTierService;
  bracket: Pick<SportEventBracketService, 'releaseBlockers'>;
  /** The teams holding each bracket match, which place a game the feed names no round for (#2182). */
  seats: Pick<BracketSeatService, 'matchHolders'>;
  lifecycle: Pick<EventLifecycleService, 'applySportEventStatusTransition' | 'sportEventRescheduledJobs'>;
  /** A new start moves the event's contests' entry reminders (#1170). */
  contests: Pick<ContestRepository, 'recheckReminders'>;
  /** Whether members were told of a synced event's move recently, so the feed's next one waits (#1735). */
  rescheduleNotices: Pick<RescheduleNoticeGap, 'toldRecently' | 'lastToldStarts'>;
  /** The app's one CDN invalidator: a new edition can be what an event page offers, so its write clears the public event pages. */
  cdn: CdnInvalidator;
  /** What follows each results, field or game change it writes (#1946): the app's one map. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  logger?: FastifyBaseLogger;
  now: Clock;
}

/** The error each test-slot refusal answers with (#2004). */
const TEST_EVENT_SLOT_REFUSALS: Readonly<Record<TestEventSlotRefusal, (seasonSlotId: string, sportLeagueName: string) => SportEventError>> = {
  SEASON_SLOT_NOT_TEST: () => new SportEventError('Only a test slot takes an event made by hand; the sync makes every other.', 'SEASON_SLOT_NOT_TEST', 422),
  SEASON_SLOT_NOT_CURRENT: (seasonSlotId, sportLeagueName) =>
    new SportEventError(`Season slot ${seasonSlotId} is not in ${sportLeagueName}'s current Season.`, 'SEASON_SLOT_NOT_CURRENT', 422),
  SEASON_SLOT_TAKEN: (seasonSlotId) => new SportEventError(`Season slot ${seasonSlotId} already has an event.`, 'SEASON_SLOT_TAKEN', 409),
  SEASON_SLOT_LOCK_PASSED: (seasonSlotId) => new SportEventError(`Season slot ${seasonSlotId} already locked, so an event made on it could never open.`, 'SEASON_SLOT_LOCK_PASSED', 409),
};

/** What a root admin may change on an event: never its dates, which are its slots' (#2004). */
export type SportEventAdminUpdate = Omit<SportEventEdit, 'startDate' | 'end'>;

/**
 * Owns sport events: creation, reads, updates, release and deletion; status moves go through
 * `EventLifecycleService`.
 */
export class SportEventService {
  constructor(private readonly deps: SportEventServiceDeps) {}

  /**
   * One event list (#2983), never paged (§16): one Season's, one sport league's (every Season), or a
   * sport's events a contest can be made on now, soonest first (#3142: the API decides which, not
   * the caller). Exactly one of the three is named, so the list never reads every event ever with
   * its counts (#1180): 400
   * SPORT_EVENT_FILTER_REQUIRED otherwise. This is a member's list: released events only (#431),
   * a sport's only those of sport leagues switched on (#1812). A member lists no sport league
   * (the route refuses it), so a league list is refused here too.
   */
  async listReleasedEvents(query: SportEventListRequest): Promise<SportEventSummary[]> {
    const list = this.whichList(query);
    if (list.of === 'league') this.refuseList(query);
    const events = list.of === 'season'
      ? await this.deps.sportEvents.findReleasedBySeason(list.sportLeagueSeasonId)
      : await this.deps.sportEvents.findReleasedOfferableBySport(list.sport);
    return this.listed(query, events, await this.summarize(events));
  }

  /** A root admin's list (#431, #1198): DRAFT events and switched-off sport leagues too, with the admin's counts. */
  async listEventsForAdmin(query: SportEventListRequest): Promise<SportEventSummary[]> {
    const list = this.whichList(query);
    const events = list.of === 'season'
      ? await this.deps.sportEvents.findBySeason(list.sportLeagueSeasonId)
      : list.of === 'league'
        ? await this.deps.sportEvents.findBySportLeague(list.sportLeagueId)
        : await this.deps.sportEvents.findOfferableBySport(list.sport);
    return this.listed(query, events, await this.summarizeForAdmin(events));
  }

  private listed(query: SportEventListRequest, events: readonly SportEvent[], summaries: SportEventSummary[]): SportEventSummary[] {
    this.deps.logger?.info({ action: 'events.list.success', data: { ...query, count: events.length } }, 'Listed sport events');
    return summaries;
  }

  /** The one list a query names: a Season, a sport league, or a sport's offerable events; 400 otherwise. */
  private whichList(query: SportEventListRequest):
    | { of: 'season'; sportLeagueSeasonId: string }
    | { of: 'league'; sportLeagueId: string }
    | { of: 'sport'; sport: Sport } {
    this.deps.logger?.debug({ action: 'events.list.start', data: { ...query } }, 'Listing sport events');
    const { sport, sportLeagueId, sportLeagueSeasonId } = query;
    if (sportLeagueSeasonId !== undefined && sport === undefined && sportLeagueId === undefined) {
      return { of: 'season', sportLeagueSeasonId };
    }
    if (sportLeagueId !== undefined && sport === undefined && sportLeagueSeasonId === undefined) {
      return { of: 'league', sportLeagueId };
    }
    if (sport !== undefined && sportLeagueId === undefined && sportLeagueSeasonId === undefined) {
      return { of: 'sport', sport };
    }
    return this.refuseList(query);
  }

  private refuseList(query: SportEventListRequest): never {
    this.deps.logger?.warn({ action: 'events.list.filterRequired', data: { ...query } }, 'Rejected a sport event list naming no one list');
    throw new SportEventError('Choose one Season, one sport league, or a sport.', 'SPORT_EVENT_FILTER_REQUIRED', 400);
  }

  /**
   * A test event on test slots (#2004, plan §2, #2006): only a test slot takes an event made by
   * hand, since the sync makes every other. Each slot must be free and in its league's current
   * Season, all of one Season; the event's dates are the slots'. One slot plays the league's
   * default round count in it; several play a round each, in play order (a test bracket, its
   * FINAL slot last). 404 SEASON_SLOT_NOT_FOUND; 422 SEASON_SLOT_NOT_TEST,
   * SEASON_SLOT_NOT_CURRENT, SEASON_SLOTS_NOT_ONE_SEASON; 409 SEASON_SLOT_TAKEN.
   */
  async createEvent(input: CreateSportEventInput): Promise<SportEventAdminSummary> {
    if (input.seasonSlotIds.length === 0) throw new SportEventError('A test event is made on at least one test slot.', 'SEASON_SLOT_NOT_FOUND', 404);
    const seasonSlotIds = [...new Set(input.seasonSlotIds)];
    const byId = new Map((await this.deps.seasons.findSlotsByIds(seasonSlotIds)).map((found) => [found.slot.id, found]));
    const founds = seasonSlotIds.map((seasonSlotId) => {
      const found = byId.get(seasonSlotId);
      if (found === undefined) throw new SportEventError(`Season slot ${seasonSlotId} was not found.`, 'SEASON_SLOT_NOT_FOUND', 404);
      return found;
    });
    const seasonIds = new Set(founds.map((found) => found.sportLeagueSeasonId));
    const [first] = founds;
    if (first === undefined || seasonIds.size !== 1) {
      throw new SportEventError('A test event\'s slots are all of one Season.', 'SEASON_SLOTS_NOT_ONE_SEASON', 422);
    }
    const { sportLeague } = await this.resolveSportLeague(first.sportLeagueId);
    for (const found of founds) {
      const refusal = testEventSlotRefusal(
        { isTestData: found.slot.isTestData, sportEventId: found.sportEventId, locksAt: found.slot.locksAt },
        found.sportLeagueSeasonId === sportLeague.currentSeasonId,
        this.deps.now(),
      );
      if (refusal !== null) throw TEST_EVENT_SLOT_REFUSALS[refusal](found.slot.id, sportLeague.name);
    }
    const slots = founds.map((found) => found.slot);
    // A test slot is always made with a start (createTestSlot), so its dates are never null.
    const dates = eventDatesFromSlots(slots);
    if (dates === null) throw new Error(`Season slots ${input.seasonSlotIds.join(', ')} have no start.`);
    // A round in each of several slots, or the rounds asked for in one (#2008): the event's round
    // count is then its Round rows.
    if (slots.length > 1 && input.rounds !== undefined) {
      throw new SportEventError('A test event on several slots plays a round in each, so its rounds come from them.', 'EVENT_ROUNDS_FROM_SLOTS', 422);
    }
    const rounds = slots.length > 1 ? slots.length : input.rounds ?? 1;
    const found = first;

    const summary = onlyOne(await this.createEditions(sportLeague, [{
      event: {
        name: input.name,
        venue: input.venue,
        location: input.location,
        startDate: dates.startDate,
        ...(dates.end !== null && { end: dates.end }),
        sportLeagueId: sportLeague.id,
        sportLeagueSeasonId: found.sportLeagueSeasonId,
        autoLifecycleEnabled: input.autoLifecycleEnabled ?? true,
        seasonSlotIds: slots.map((slot) => slot.id),
      },
      rounds: dailyRoundSchedule(rounds, dates.startDate),
    }], slots), 'created event');
    const derived = await this.deps.derivations.afterWrite([summary.event.id], [EventWrite.EVENT_CREATED]);

    this.deps.logger?.info(
      { sportEventId: summary.event.id, sportLeagueId: sportLeague.id, sportLeagueSeasonId: found.sportLeagueSeasonId, seasonSlotIds: slots.map((slot) => slot.id), rounds },
      'Created test sport event',
    );
    // Its slots' locks, worked out by the derivation, as a read now gives them.
    return derived.locks === 0 ? summary : onlyOne(await this.withSlotsNow([summary]), 'created event');
  }

  /**
   * The codes a Season's events sync asks its provider's timed starts for (#2781): the field
   * window's slots not yet due, as `timedStartCodes` gives them from the Season's synced slots. Read
   * before the sync's unit of work opens (#3005), so the provider is asked outside it; the import
   * takes only those the slots still give. A slot its name places for the first time in the same
   * run is asked for on the next run. The league's time zone is the caller's, which has read the
   * league already.
   */
  async timedStartCodesOf(input: { timeZone: string; sportLeagueSeasonId: string; sportLeagueProviderMappingId: string }): Promise<string[]> {
    const slots = await this.deps.seasons.findSyncSlots(input.sportLeagueSeasonId, input.sportLeagueProviderMappingId);
    return timedStartCodes(slots, input.timeZone, this.now());
  }

  /**
   * #385, #2003, #2005 — one Season's provider slate, created in that Season in one action, in a
   * fixed number of queries however long the slate (#1253), each with the provider's id for it
   * (#2004). Each provider event's games are matched to the Season's slots by the code the
   * provider names their place by, through the league's slot provider mappings
   * (`matchProviderSlots`): an event is created only for the slots it matches that are free, and
   * only when one of them is listed by one of the league's active contest templates, so no event
   * nobody can play is made (domain-model-concepts §1 *The sync owns events*). Its dates are those slots'. A code no mapping includes is
   * synced nowhere and comes back in `unmatched`, for the sync's finding.
   *
   * Events PoolMaster already has are skipped rather than refused, so the import can be run again:
   * one already linked to the provider event is reported as linked, takes any slot its games now
   * reach that no event plays yet (a playoff's later rounds), and keeps updating through
   * `keepProviderEventsCurrent`. Events are told apart by the provider's id, never by name (#2010).
   * A provider event whose start has passed is skipped too (#1821): created now it would be a
   * draft nobody can release or play. Every matched slot takes its dates from its games. Nothing is
   * ever deleted: a page that lists fewer events or games leaves the rest as they are.
   *
   * A league whose provider mapping has NAME_PATTERN mappings (an open phase, #2011) places a
   * tournament no code places by its normalized name, once: its Season slot is created, or the
   * existing one linked, to the tournament's code, which matches it from then on. A name that
   * matches nothing, or more than one slot, places nothing and is reported in `unplacedNames`.
   */
  async importProviderSeason(input: {
    sportLeagueId: string;
    sportLeagueSeasonId: string;
    providerCode: ProviderCode;
    /** The league's selected provider mapping, whose slot provider mappings name the codes. */
    sportLeagueProviderMappingId: string;
    providerEvents: ReadonlyArray<ProviderEventDetail & { externalId: string }>;
    /**
     * The Season slots a player rating window names (#2030, slice 26.4: `windowSlotsNeeded`): each
     * gets an unreleased event once its games are placed in it, though no template lists it and its
     * games have started, so its Games can count in the window. Empty or absent for none.
     */
    ratingSlotIds?: ReadonlySet<string>;
    /**
     * The provider's timed starts (#2781), read before the import's unit of work opens for the
     * codes `timedStartCodesOf` gave (#3005): only those of the codes the import's own slots still
     * give are taken. Absent where the sync reads none.
     */
    timedStarts?: readonly ProviderTimedStart[];
  }): Promise<ProviderSeasonImport> {
    const { sportLeague } = await this.resolveSportLeague(input.sportLeagueId);
    const now = this.now();
    const listsSessions = input.providerEvents.some((providerEvent) => providerEvent.sessions !== undefined);
    const namesFormats = input.providerEvents.some((providerEvent) => providerEvent.format !== undefined);
    const [linkedEvents, seasonSlots, testSlots, namePatterns, playedSessions, scoredFormats] = await Promise.all([
      // Only an id that names one of our events is looked up: a slate's events are found by their slots (#2338).
      this.deps.sportEvents.findByProviderRefs(input.providerCode, input.sportLeagueId, eventIdsOf(input.providerEvents)),
      this.deps.seasons.findSyncSlots(input.sportLeagueSeasonId, input.sportLeagueProviderMappingId),
      // A provider naming our own keys reaches the test slots its documents name by id (#3290); any other reaches none.
      this.deps.seasons.findTestSyncSlots(input.sportLeagueSeasonId, input.sportLeagueProviderMappingId),
      this.deps.seasons.findSlotNamePatterns(input.sportLeagueProviderMappingId),
      // Only a slate that lists sessions reads which of them its league plays.
      listsSessions ? this.deps.seasons.findPlayedSessions(input.sportLeagueProviderMappingId) : NO_PLAYED_SESSIONS,
      // Only a slate that names formats reads which of them its league's provider scores (#2430).
      namesFormats ? this.deps.seasons.findScoredFormats(input.sportLeagueProviderMappingId) : [],
    ]);
    const ratingSlotIds = input.ratingSlotIds ?? new Set<string>();
    const scored = new Set<CompetitionFormat>(scoredFormats);
    const named = await this.placeByName(input, seasonSlots, namePatterns);
    // Names and bracket seats place only synced slots: a test slot is reached by its own id alone.
    const syncedSlots = named.slots;
    const slots = [...syncedSlots, ...testSlots];
    // A day-only slot's start from its provider's first timed start (#2781): asked only for the
    // field window's slots not yet due. The slot's dates are written below, by the one writer.
    const codes = new Set(input.timedStarts === undefined ? [] : timedStartCodes(slots, sportLeague.timeZone, now));
    const timed = new Map((input.timedStarts ?? []).filter(({ code }) => codes.has(code)).map(({ code, startsAt }) => [code, startsAt]));
    const timedEvents = timed.size === 0 ? input.providerEvents : input.providerEvents.map((providerEvent) => ({
      ...providerEvent,
      providerSlots: providerEvent.providerSlots.map((play) => withTimedStart(play, timed)),
    }));
    const providerEvents = await this.placeByBracket({ ...input, providerEvents: timedEvents }, syncedSlots);
    // A provider event's games can reach several competitions, each with its own event (#2154).
    const linkedIdsByExternalId = new Map<string, string[]>();
    for (const event of linkedEvents) {
      for (const externalId of externalIdsAt(event, input.providerCode)) linkedIdsByExternalId.set(externalId, [...(linkedIdsByExternalId.get(externalId) ?? []), event.id]);
    }
    const groupsByEvent = new Map<string, Set<string>>();
    for (const slot of slots) {
      if (slot.sportEventId !== null) groupsByEvent.set(slot.sportEventId, (groupsByEvent.get(slot.sportEventId) ?? new Set()).add(eventGroupOf(slot)));
    }
    /**
     * The event on a group's slots, by its group (#2182): one event per group, whatever provider id
     * it was linked by. A Season's slate finds its weeks' events and its postseason's event this
     * way alone, and none of them holds the slate's id (#2338).
     */
    const slotEventOf = new Map(slots.flatMap((slot) => (slot.sportEventId === null ? [] : [[eventGroupOf(slot), slot.sportEventId] as const])));
    /** The events a slate reached by their slots, by event id, with the slate's id: kept current by `keepProviderEventsCurrent`. */
    const slateEvents = new Map<string, string>();
    // A window takes dates only from games between teams on its event's field (#2012): one read of
    // the linked and slot-found events' fields, and none for a Season with no window.
    const fieldEventIds = [...new Set([...linkedEvents.map((event) => event.id), ...slotEventOf.values()])];
    const fields = fieldEventIds.length === 0 || !slots.some((slot) => slot.window !== null)
      ? new Map<string, ReadonlySet<string>>()
      : await this.deps.sportEvents.findFieldFeedIds(input.providerCode, input.sportLeagueId, fieldEventIds);

    const editions: NewEdition[] = [];
    /** Each edition's name from the model (`syncedEventName`), in step with `editions`; undefined where the provider's name stands. */
    const editionNames: Array<ModelEventName | undefined> = [];
    /** Each edition's slots, in step with `editions`: a new event whose slot this import dates is rescheduled with those dates. */
    const editionSlotIds: string[][] = [];
    const skipped: ProviderSeasonImport['skipped'] = [];
    const roundCountMismatches: ProviderSeasonImport['roundCountMismatches'] = [];
    const unmatched: Array<ProviderSeasonImport['unmatched'][number]> = [];
    const eventSlots: SyncedSlotsRecord['eventSlots'][number][] = [];
    const slotDates: SyncedSlotsRecord['slotDates'][number][] = [];
    /** Each event playing a slot the plays dated (#2689). */
    const rescheduledEvents = new Set<string>();
    /** By Season slot, so a slot two provider events reach is reported once. */
    const changedAfterCompleted = new Map<string, ProviderSeasonImport['changedAfterCompleted'][number]>();
    const confirmedWindows = new Set<string>();
    /** Each slot's play the feed dates it by, as it came: what a root admin's start fill is decided against (#3498). */
    const fedStarts: Array<{ slot: SyncSeasonSlot; play: ProviderSlotPlay }> = [];
    const placed: ProviderSeasonImport['placed'] = [];
    const unplaced: ProviderSeasonImport['unplaced'] = [];
    const conflicted: ProviderSeasonImport['conflicted'] = [];
    const unnamedSlots: ProviderSeasonImport['unnamedSlots'] = [];
    /** Slots an event of this slate takes, so a second provider event cannot take one too. */
    // A slot a root admin finished takes no event either (`takesAnEvent`, #3505).
    const taken = new Set(slots.flatMap((slot) => (takesAnEvent(slot) ? [] : [slot.seasonSlotId])));
    /** The finished slots no event plays: an event listed for one is reported, by slot. */
    const finished = new Set(slots.flatMap((slot) => (slot.sportEventId === null && !takesAnEvent(slot) ? [slot.seasonSlotId] : [])));
    const finishedSlotsListed = new Map<string, ProviderSeasonImport['finishedSlotsListed'][number]>();
    for (const providerEvent of providerEvents) {
      const { externalId, name } = providerEvent;
      const linkedIds = linkedIdsByExternalId.get(externalId) ?? [];
      /**
       * The linked event of an event group (`eventGroupOf`): its games' event there, and the field its window slots
       * read. A linked event holding no slot yet is the first group's to reach it (see
       * `eventGroupsOf`), and no other's.
       */
      const linkedIn = (groupId: string) => slotEventOf.get(groupId)
        ?? linkedIds.find((id) => groupsByEvent.get(id)?.has(groupId) === true)
        ?? linkedIds.find((id) => !groupsByEvent.has(id));
      const fieldOf = (slot: SyncSeasonSlot) => {
        const linkedId = linkedIn(eventGroupOf(slot));
        return (linkedId === undefined ? undefined : fields.get(linkedId)) ?? new Set<string>();
      };
      const { matched, unmatched: missed, unplaced: unplacedGames, conflicted: conflictedGames } = matchProviderSlots(providerEvent.providerSlots, slots, fieldOf);
      for (const play of missed) {
        // A tournament name matching handled is reported by its name, not again by its vendor id.
        const handled = play.place.matchType === SlotProviderMatchType.PROVIDER_CODE && named.handledCodes.has(play.place.code);
        if (!handled && !unmatched.some((each) => samePlace(each.place, play.place))) unmatched.push({ place: play.place, eventName: name });
      }
      unplaced.push(...unplacedGames.map((game) => ({ ...game, eventName: name })));
      conflicted.push(...conflictedGames.map((game) => ({ ...game, eventName: name })));
      for (const { slot, play, fromGames } of matched) {
        // A test slot's dates are its test event's, never bound to the Season's span (#3290): only a synced slot's play is held to it.
        if (!slot.testSlot) placed.push({ ...play, eventName: name });
        // A window holding no game of the event's own teams is no evidence of its dates (#2012).
        if (!fromGames) continue;
        if (!slot.datedByGames) fedStarts.push({ slot, play });
        const change = slotDatesChange(slot, playKeepingTimedStart(slot, play, sportLeague.timeZone));
        // A COMPLETED slot keeps its dates (#2351): its event's root admin hears of the late game instead.
        if (change?.kind === 'CHANGED_AFTER_COMPLETED' && slot.sportEventId !== null) changedAfterCompleted.set(slot.seasonSlotId, { sportEventId: slot.sportEventId, seasonSlotId: slot.seasonSlotId });
        // A slot with a placed Game is dated from its Games alone (#2689, `SeasonSlotDatesService`).
        if (change?.kind === 'MOVE' && !slot.datedByGames) {
          slotDates.push({ seasonSlotId: slot.seasonSlotId, startsAt: change.startsAt, startsAtPrecision: change.startsAtPrecision, endsAt: change.endsAt, endsAtPrecision: change.endsAtPrecision });
          // Its locks and tiebreakers follow the new dates (#3078).
          if (slot.sportEventId !== null) rescheduledEvents.add(slot.sportEventId);
        }
        // The feed placed the event's own game in a best-guess window: the window is now the feed's.
        if (slot.window?.status === SlotWindowStatus.TENTATIVE) confirmedWindows.add(slot.seasonSlotId);
      }
      const free = matched.filter(({ slot }) => !taken.has(slot.seasonSlotId));
      // The provider event's own test slots are one group: the event its document states by their ids (#3290).
      const groupOf = providerEventGroupOf(matched.map(({ slot }) => slot));
      // One event per event group its games reach (#2154, #2182): a competition, or each slot of one
      // whose slots are events of their own. A season's slate of college football games
      // reaches its bowls, its conference title games and its CFP, and no event crosses competitions.
      // A group with a linked event gives it its free slots; any other makes one when playable.
      const judged = (matched.length === 0 ? [null] : eventGroupsOf(matched, groupOf)).flatMap((groupId) => {
        // A group already holding an event by any of its slots is that event's (a test event a later document names more slots of).
        const heldBy = matched.find(({ slot }) => groupOf(slot) === groupId && slot.sportEventId !== null)?.slot.sportEventId ?? undefined;
        const linkedId = groupId === null ? undefined : heldBy ?? linkedIn(groupId);
        const freeInGroup = free.filter(({ slot }) => groupOf(slot) === groupId);
        const finishedInGroup = matched.filter(({ slot }) => groupOf(slot) === groupId && finished.has(slot.seasonSlotId)).map(({ slot }) => slot);
        const listFinished = () => {
          for (const slot of finishedInGroup) if (!finishedSlotsListed.has(slot.seasonSlotId)) finishedSlotsListed.set(slot.seasonSlotId, { seasonSlotId: slot.seasonSlotId, externalId });
        };
        if (linkedId !== undefined && groupId !== null) {
          // The linked event would have taken them.
          listFinished();
          groupsByEvent.set(linkedId, (groupsByEvent.get(linkedId) ?? new Set()).add(groupId));
          if (providerEvent.idKind === ProviderEventIdKind.SEASON_SLATE) slateEvents.set(linkedId, externalId);
          for (const { slot } of freeInGroup) {
            taken.add(slot.seasonSlotId);
            eventSlots.push({ sportEventId: linkedId, sportLeagueSeasonId: input.sportLeagueSeasonId, seasonSlotId: slot.seasonSlotId });
          }
          return [];
        }
        const inGroup = matched.filter(({ slot }) => groupOf(slot) === groupId);
        const freeSlots = freeInGroup.map(({ slot }) => slot);
        const reason = unplayableReason(providerEvent, inGroup, freeSlots, oneEventSlotsBeside(freeSlots, slots, taken), now, ratingSlotIds);
        if (finishedInGroup.length === 0) return [{ plays: freeInGroup, reason }];
        // A finished slot is reported only where the event would have been made with it free: one
        // whose start had passed, or that no template lists, was never to be made there (#3505).
        const withFinished = [...freeSlots, ...finishedInGroup];
        const reasonIfFree = unplayableReason(providerEvent, inGroup, withFinished, oneEventSlotsBeside(withFinished, slots, taken), now, ratingSlotIds);
        if (reasonIfFree === null) listFinished();
        return [{ plays: freeInGroup, reason: reason !== null && reasonIfFree === null ? 'SLOT_FINISHED' as const : reason }];
      });
      // An event that lists sessions plays those of its league's types as Rounds: with none scheduled, it has nothing to play yet.
      const rounds = providerEvent.sessions === undefined ? undefined : sessionRounds(providerEvent.sessions, playedSessions);
      const playable = judged.flatMap(({ plays, reason }) => (reason === null ? [plays] : []));
      if (playable.length > 0 && rounds?.length === 0) {
        skipped.push({ externalId, name, reason: 'NO_PLAYED_SESSION' });
        continue;
      }
      if (playable.length === 0) {
        // Nothing new: already linked, or the first competition's own reason (NO_SLOT or ALREADY_STARTED when nothing matched).
        const [first] = judged;
        skipped.push({ externalId, name, reason: linkedIds.length > 0 || first === undefined ? 'ALREADY_LINKED' : first.reason ?? 'SLOT_TAKEN' });
        continue;
      }
      // An event of a format its provider does not score is never offered (#2430): no event, so no contest.
      if (providerEvent.format !== undefined && !scored.has(providerEvent.format)) {
        skipped.push({ externalId, name, reason: 'FORMAT_NOT_SCORED' });
        continue;
      }
      // A field's round count is the feed's (#2355): with no rounds or sessions listed yet, it waits.
      if (rounds === undefined && providerEvent.rounds === undefined && playable.some((plays) => !playsHeadToHead(plays.map(({ slot }) => slot)))) {
        skipped.push({ externalId, name, reason: 'NO_ROUNDS_LISTED' });
        continue;
      }
      for (const plays of playable) {
        for (const { slot } of plays) taken.add(slot.seasonSlotId);
        // A competition that is one event is made over all its free slots at once (#2182), so its
        // rounds are all there before its later rounds have games: a postseason's bracket.
        const unplayed = oneEventSlotsBeside(plays.map(({ slot }) => slot), slots, taken);
        for (const slot of unplayed) taken.add(slot.seasonSlotId);
        // The model names its event where it can (#2154, #2182), and a week event stores no name (#2314);
        // else the feed's own name for one of our events.
        const modelName = plays.map(({ slot }) => syncedEventName(slot)).find((each) => each !== undefined);
        const editionName = modelName === undefined ? name : modelName.name;
        // A slate names none of our events (#2442): with no competition or slot name, and no week, the model has none to give it.
        if (modelName === undefined && editionName === null) {
          skipped.push({ externalId, name, reason: 'NO_EVENT_NAME' });
          unnamedSlots.push(...plays.map(({ slot }) => ({ seasonSlotId: slot.seasonSlotId, externalId })));
          continue;
        }
        // The feed's round count is for its one event: a provider event split into several (a
        // regular season's weeks) states none of theirs (#3653).
        const statedRounds = judged.length === 1 && providerEvent.sessions === undefined ? providerEvent.rounds : undefined;
        // An event across several head-to-head slots plays a round in each: a feed stating another count is raised, never reconciled (#3653).
        if (!statedRoundsFitSlots([...plays.map(({ slot }) => slot), ...unplayed], statedRounds)) {
          skipped.push({ externalId, name, reason: 'ROUND_COUNT_MISMATCH' });
          roundCountMismatches.push({ externalId, name, stated: providerEvent.rounds ?? 0, slots: plays.length + unplayed.length });
          continue;
        }
        editionNames.push(modelName);
        editionSlotIds.push(plays.map(({ slot }) => slot.seasonSlotId));
        editions.push(providerEdition({
          ...providerEvent,
          ...(playsHeadToHead(plays.map(({ slot }) => slot)) && { rounds: statedRounds }),
          name: editionName,
          sportLeagueId: sportLeague.id,
          sportLeagueSeasonId: input.sportLeagueSeasonId,
          providerCode: input.providerCode,
          plays: plays.map(({ slot, play }) => ({ seasonSlotId: slot.seasonSlotId, startsAt: play.startsAt, endsAt: play.endsAt, endsAtPrecision: play.endsAtPrecision, matchFormat: slot.matchFormat })),
          unplayedSeasonSlotIds: unplayed.map((slot) => slot.seasonSlotId),
          sessionRounds: rounds,
        }));
      }
    }
    // The new events, their slots' dates and what both move (each event's locks and tiebreaker
    // games, #3078) are one unit of work (#3111): each event derives once, after its slots are dated,
    // so a new event's locks read its first starts. A derivation that fails takes its write back
    // with it, and the next sync writes both.
    const { written, slotStartFills } = await this.deps.derivations.writeAndDerive(async () => {
      const at = this.now();
      const fills = await this.slotStartFills(input.sportLeagueSeasonId, fedStarts);
      // A fill a day only met keeps its start (#3498): the slot's dates are its start with the feed's end.
      const keptStarts = new Map(fills.met.flatMap((met) => (met.decision === AutoWriteDecision.KEEP_ENTRY ? [[met.seasonSlotId, met.play] as const] : [])));
      const slotDatesWritten = keptStarts.size === 0 ? slotDates : [
        ...slotDates.filter((dated) => !keptStarts.has(dated.seasonSlotId)),
        ...fedStarts.flatMap(({ slot }) => {
          const kept = keptStarts.get(slot.seasonSlotId);
          const change = kept === undefined ? null : slotDatesChange(slot, kept);
          return change?.kind === 'MOVE' ? [{ seasonSlotId: slot.seasonSlotId, startsAt: change.startsAt, startsAtPrecision: change.startsAtPrecision, endsAt: change.endsAt, endsAtPrecision: change.endsAtPrecision }] : [];
        }),
      ];
      const editionsWritten = await this.createEditions(sportLeague, editions);
      const datedSlotIds = new Set(slotDates.map((dated) => dated.seasonSlotId));
      editionsWritten.forEach(({ event }, index) => {
        if ((editionSlotIds[index] ?? []).some((seasonSlotId) => datedSlotIds.has(seasonSlotId))) rescheduledEvents.add(event.id);
      });
      await this.deps.seasons.recordSyncedSlots({
        eventSlots,
        slotDates: slotDatesWritten,
        confirmedWindows: [...confirmedWindows],
        startFills: { at, effects: fills.effects },
      });
      return {
        written: editionsWritten,
        slotStartFills: fills,
        changed: [
          ...editionsWritten.map(({ event }) => ({ sportEventId: event.id, wrote: [EventWrite.EVENT_CREATED] })),
          ...[...rescheduledEvents].map((sportEventId) => ({ sportEventId, wrote: [EventWrite.SLOTS_RESCHEDULED] })),
        ],
      };
    });
    // A slate's events are found by Season and slot, so an id one still holds at this provider (an
    // older slate's or a week's) names nothing and goes (#2338).
    if (slateEvents.size > 0) await this.deps.sportEvents.deleteProviderRefs(input.providerCode, [...slateEvents.keys()]);
    // The new events' slots as they now stand, with the dates and locks just written.
    const created = await this.withSlotsNow(written);
    // A window this import confirmed no longer needs its dates.
    const windowSlots = slots.filter((slot) => slot.placedByWindow);
    const slotsNeedingDates = windowSlots.length === 0 ? null : windowSlots.map((slot) => ({
      seasonSlotId: slot.seasonSlotId,
      failing: slotNeedsDates(confirmedWindows.has(slot.seasonSlotId) && slot.window !== null ? { ...slot, window: { ...slot.window, status: SlotWindowStatus.CONFIRMED } } : slot),
    }));
    const conferenceSlots = slots.filter((slot) => slot.conferenceTeams !== null);
    const slotsWithoutConferenceTeams = conferenceSlots.length === 0 ? null : conferenceSlots
      .map((slot) => ({ seasonSlotId: slot.seasonSlotId, failing: slot.conferenceTeams?.size === 0 }));

    this.deps.logger?.info(
      {
        sportLeagueId: input.sportLeagueId,
        sportLeagueSeasonId: input.sportLeagueSeasonId,
        providerCode: input.providerCode,
        createdCount: created.length,
        skippedCount: skipped.length,
        alreadyStartedCount: skipped.filter((row) => row.reason === 'ALREADY_STARTED').length,
        slotsLinkedCount: eventSlots.length,
        slotDatesChangedCount: slotDates.length,
        changedAfterCompletedSlotIds: [...changedAfterCompleted.keys()],
        unmatchedPlaces: unmatched.map((each) => each.place),
        // Provider events whose games carry no place at all, which no slot mapping can place.
        noCodeCount: input.providerEvents.filter((providerEvent) => providerEvent.providerSlots.length === 0).length,
        unplacedGameCount: unplaced.length,
        windowsConfirmedCount: confirmedWindows.size,
        slotsNeedingDates,
        slotsWithoutConferenceTeams,
      },
      'Imported provider Season',
    );
    const eventNames = new Map<string, ModelEventName>([
      ...slots.flatMap((slot) => {
        const modelName = syncedEventName(slot);
        return slot.sportEventId === null || modelName === undefined ? [] : [[slot.sportEventId, modelName] as const];
      }),
      ...written.flatMap(({ event }, index) => {
        const modelName = editionNames[index];
        return modelName === undefined ? [] : [[event.id, modelName] as const];
      }),
    ]);
    const unscoredFormats = providerEvents.flatMap(({ externalId, name, format }) => (
      format !== undefined && !scored.has(format) ? [{ externalId, name, format, linked: linkedIdsByExternalId.has(externalId) }] : []
    ));
    return { created, skipped, roundCountMismatches, unscoredFormats, unmatched, placed, unplaced, conflicted, slotsNeedingDates, slotsWithoutConferenceTeams, unplacedNames: named.unplaced, eventNames, slateEvents, changedAfterCompleted: [...changedAfterCompleted.values()], unnamedSlots, finishedSlotsListed: [...finishedSlotsListed.values()], slotStartFills: { flags: slotStartFills.flags, closedOverrideIds: slotStartFills.closedOverrideIds, met: slotStartFills.met } };
  }

  /**
   * The feed's starts against the root admins' standing start fills of the Season's slots (#3498),
   * read under the Season's lock in the sync's unit of work, with each filled slot's start read again
   * under it (an entry may have filled it since the slots were read). One read, and two more only
   * where a fill stands. Each play is decided by the one rule of both the slot's feed writers (`fedSlotStarts`).
   */
  private async slotStartFills(sportLeagueSeasonId: string, fedStarts: ReadonlyArray<{ slot: SyncSeasonSlot; play: ProviderSlotPlay }>): Promise<FedSlotStarts<ProviderSlotPlay>> {
    const none: FedSlotStarts<ProviderSlotPlay> = { effects: [], flags: [], closedOverrideIds: [], met: [] };
    if (fedStarts.length === 0) return none;
    const fills = await standingOverridesToWrite(this.deps.overrides, [AdminOverrideFact.SEASON_SLOT_START], { sportLeagueSeasonId });
    const filledIds = new Set(fills.flatMap((fill) => (fill.fact === AdminOverrideFact.SEASON_SLOT_START ? [fill.where.seasonSlotId] : [])));
    const filled = fedStarts.filter(({ slot }) => filledIds.has(slot.seasonSlotId));
    if (filled.length === 0) return none;
    const stored = new Map((await this.deps.seasons.findSlotStartTargets(filled.map(({ slot }) => slot.seasonSlotId))).map((target) => [target.seasonSlotId, target.start] as const));
    const starts: Array<FedSlotStart<ProviderSlotPlay>> = filled.map(({ slot, play }) => ({ seasonSlotId: slot.seasonSlotId, stored: stored.get(slot.seasonSlotId) ?? null, play }));
    return fedSlotStarts(fills, starts);
  }

  /**
   * Codes each game the feed names no round for by the bracket (#2182): a series playoffs' game
   * takes the slot of the match its two teams hold, a first-round match by its seats and a later
   * one by its stored sides. One read, and none when no game lacks a place.
   */
  private async placeByBracket<Event extends ProviderEventDetail>(
    { sportLeagueSeasonId, sportLeagueProviderMappingId, providerEvents }: { sportLeagueSeasonId: string; sportLeagueProviderMappingId: string; providerEvents: readonly Event[] },
    slots: readonly SyncSeasonSlot[],
  ): Promise<Event[]> {
    // Only a game with no place at all, or the postseason with no round (a series', #3214), is coded here. A WHOLE_SEASON week (#2165) is never bracket-coded:
    // the feed sending it (college football) seats its playoff by date window, not by coded rounds, so a
    // week no mapping names is placed by the matcher's placeless path instead.
    const uncoded = providerEvents.some((providerEvent) => providerEvent.providerSlots.some((play) => (play.place === null || isRoundlessPostseason(play.place)) && play.teams?.length === 2));
    const coded = slots.filter((slot) => slot.providerPlace !== null);
    if (!uncoded || coded.length === 0) return [...providerEvents];
    const holders = await this.deps.seats.matchHolders(sportLeagueSeasonId, coded.map((slot) => slot.seasonSlotId), sportLeagueProviderMappingId);
    return providerEvents.map((providerEvent) => ({ ...providerEvent, providerSlots: placePlaysByBracket(providerEvent.providerSlots, holders, coded) }));
  }

  /**
   * The name step of a Season import (#2011): each provider event of one play that no mapping
   * places, by a vendor id, is placed by its normalized name (`placeSlotsByName`), the slots it
   * places are written, and the Season's slots read again so the import matches them by that id. Nothing is read or written
   * for a league with no NAME_PATTERN mapping.
   */
  private async placeByName(
    input: { sportLeagueId: string; sportLeagueSeasonId: string; sportLeagueProviderMappingId: string; providerEvents: ReadonlyArray<ProviderEventDetail & { externalId: string }> },
    seasonSlots: SyncSeasonSlot[],
    namePatterns: readonly SlotNamePattern[],
  ): Promise<{ slots: SyncSeasonSlot[]; handledCodes: Set<string>; unplaced: ProviderSeasonImport['unplacedNames'] }> {
    const unplacedEvents = namePatterns.length === 0 ? [] : input.providerEvents.flatMap((providerEvent) => {
      const [play, ...otherPlays] = providerEvent.providerSlots;
      // Only one of our events, which the feed names, is placed by its name: a slate names none (#2442).
      // A name links only a vendor id (a tournament's): a season place is its mappings' alone.
      if (play === undefined || otherPlays.length > 0 || play.place?.matchType !== SlotProviderMatchType.PROVIDER_CODE || providerEvent.name === null) return [];
      const { place } = play;
      return matchProviderSlots([play], seasonSlots).matched.length === 0
        ? [{ name: providerEvent.name, play: { ...play, place } }]
        : [];
    });
    if (unplacedEvents.length === 0) return { slots: seasonSlots, handledCodes: new Set(), unplaced: [] };
    const placements = placeSlotsByName(unplacedEvents, seasonSlots, namePatterns);
    const links = placements.flatMap((placement) => (placement.outcome === 'LINK' ? [{ seasonSlotId: placement.seasonSlotId, code: placement.play.place.code }] : []));
    const creates = placements.flatMap((placement) => (placement.outcome === 'CREATE' ? [{ slotDefinitionId: placement.slotDefinitionId, code: placement.play.place.code }] : []));
    const unplaced = new Map<string, ProviderSeasonImport['unplacedNames'][number]>();
    for (const placement of placements) {
      if ((placement.outcome === 'UNMATCHED' || placement.outcome === 'AMBIGUOUS') && !unplaced.has(placement.normalizedName)) {
        unplaced.set(placement.normalizedName, { normalizedName: placement.normalizedName, name: placement.name, reason: placement.outcome });
      }
    }
    const { competitionMissing } = await this.deps.seasons.linkNameMatchedSlots({
      sportLeagueId: input.sportLeagueId,
      sportLeagueSeasonId: input.sportLeagueSeasonId,
      sportLeagueProviderMappingId: input.sportLeagueProviderMappingId,
      links,
      creates,
    });
    // A matched slot whose competition the Season lacks got no Season slot: said, never dropped silently.
    const missing = new Set(competitionMissing);
    for (const placement of placements) {
      if (placement.outcome === 'CREATE' && missing.has(placement.slotDefinitionId)) {
        unplaced.set(placement.normalizedName, { normalizedName: placement.normalizedName, name: placement.name, reason: 'SEASON_COMPETITION_MISSING' });
      }
    }
    this.deps.logger?.info(
      { sportLeagueId: input.sportLeagueId, sportLeagueSeasonId: input.sportLeagueSeasonId, linkedCount: links.length, createdCount: creates.length, unplacedNames: [...unplaced.keys()] },
      'Placed provider tournaments on Season slots by name',
    );
    const slots = links.length + creates.length === missing.size
      ? seasonSlots
      : await this.deps.seasons.findSyncSlots(input.sportLeagueSeasonId, input.sportLeagueProviderMappingId);
    return { slots, handledCodes: new Set(unplacedEvents.map(({ play }) => play.place.code)), unplaced: [...unplaced.values()] };
  }

  /**
   * #1727 (domain-model-concepts §1 *The sync owns events*) — a synced sport league's events keep their provider's name, venue and dates.
   * For each provider event already linked to one of the league's events, the details its status
   * still lets change (`PROVIDER_DETAILS_BY_STATUS`) are written where they differ, through
   * `updateEvent`: the admin's own path, so a moved start shifts the rounds and tells the
   * leagues as an admin's move would, and the lifecycle scheduler then moves the status on the new
   * dates. The provider wins over an admin's edit (`rules/architecture-rules.md` §4). An event that
   * plays Season slots takes its dates from those slots (`eventDatesFromSlots`), read after the
   * import wrote them, never from the provider event (#2005). A venue or end the provider does not
   * send is left as it is, not cleared. A start the feed moves again within the email settings'
   * gap of members being told of an earlier move is written, and reopens contests, but sends no
   * change email (#1735): such events come back with `membersToldRecently`, for the sync to raise
   * EVENT_START_FLAPPING. One read for the events, one for whom members were told of recently,
   * then one update per event that changed; an update that fails is logged and the rest still go.
   * It answers too which events' held-back starts may have settled (`settledStartEventIds`), for
   * the sync to tell each in a job of its own (#3150).
   */
  async keepProviderEventsCurrent(input: {
    sportLeagueId: string;
    providerCode: ProviderCode;
    providerEvents: ReadonlyArray<ProviderEventDetail & { externalId: string }>;
    /** The events the model names, not the provider (#2154, #2182), a week event by no stored name (#2314): the import's. */
    eventNames?: ReadonlyMap<string, ModelEventName>;
    /** The events a slate reached by their slots, with the slate's id (#2338): the import's. */
    slateEvents?: ReadonlyMap<string, string>;
  }): Promise<ProviderEventsKeptCurrent> {
    const slateEvents = input.slateEvents ?? new Map<string, string>();
    const [byId, bySlots] = await Promise.all([
      this.deps.sportEvents.findByProviderRefs(input.providerCode, input.sportLeagueId, eventIdsOf(input.providerEvents)),
      slateEvents.size === 0 ? [] : this.deps.sportEvents.findByIds([...slateEvents.keys()]),
    ]);
    const linkedIds = new Set(byId.map((event) => event.id));
    const linked = [...byId, ...bySlots.filter((event) => !linkedIds.has(event.id))];
    const providerEventById = new Map(input.providerEvents.map((providerEvent) => [providerEvent.externalId, providerEvent]));
    // An event that plays Season slots takes its dates from them, the one computation (#2005).
    const slotsByEvent = linked.length === 0 ? new Map<string, SportLeagueSeasonSlot[]>() : await this.deps.sportEvents.findSlots(linked.map((event) => event.id));
    const listed = linked.flatMap((event) => {
      const externalId = slateEvents.get(event.id) ?? externalIdsAt(event, input.providerCode).at(0);
      const providerEvent = externalId === undefined ? undefined : providerEventById.get(externalId);
      if (externalId === undefined || !providerEvent || event.sportLeagueId !== input.sportLeagueId) return [];
      const slotDates = eventDatesFromSlots(slotsByEvent.get(event.id) ?? []);
      const modelName = input.eventNames?.get(event.id);
      const updates = providerDetailUpdates(event, slotDates === null ? providerEvent : { ...providerEvent, ...slotDates }, modelName);
      const changed = PROVIDER_DETAILS_BY_STATUS[event.status].filter((field) => updates[field] !== undefined);
      // The details as they were, read before the write (#3283).
      const before = Object.fromEntries(changed.map((field) => [field, eventDetailOf(event, field)]));
      // The feed's own name, venue and location, which a root admin may correct (#3285, #3710): the name only where
      // the feed sets it (`eventNameSourceOf`, through the model's name the import gives), each
      // decided under the event's lock in its unit below.
      const fed: FedEventFacts = { name: modelName === undefined ? providerEvent.name ?? null : undefined, venue: providerEvent.venue, location: providerEvent.location };
      return [{ event, externalId, providerEvent, changed, before, name: event.name, fed, update: Object.fromEntries(changed.map((field) => [field, updates[field]])) }];
    });
    // A round count the feed states for a listed event (#3653), its sessions' where it lists them
    // being theirs: the same agrees, more before the start are added in one write below.
    const now = this.now();
    const listedById = new Map<string, number>();
    for (const { externalId } of listed) listedById.set(externalId, (listedById.get(externalId) ?? 0) + 1);
    const roundsDecidedFor = (event: SportEvent, stated: number, calledOff: ReadonlyMap<string, number>) => {
      const formats = new Map(event.slotDefinitions.map((definition) => [definition.id, definition.matchFormat]));
      const slots = (slotsByEvent.get(event.id) ?? []).flatMap((slot) => {
        const matchFormat = formats.get(slot.slotDefinitionId);
        return matchFormat === undefined ? [] : [{ seasonSlotId: slot.id, startsAt: slot.startsAt, matchFormat }];
      });
      return statedRoundCountOf({ roundCount: event.roundCount, calledOffRounds: calledOff.get(event.id) ?? 0, startDate: event.startDate, status: event.status, slots }, stated, now);
    };
    // The count is its one event's: a provider event split into several states none of theirs.
    const stating = listed.flatMap(({ event, externalId, providerEvent }) => {
      const stated = providerEvent.sessions === undefined && listedById.get(externalId) === 1 ? providerEvent.rounds : undefined;
      return stated === undefined ? [] : [{ event, externalId, stated }];
    });
    // The rounds called off count for nobody (#3679): a stated count is set against the rest.
    const calledOff = stating.length === 0 ? new Map<string, number>() : await this.deps.rounds.calledOffRoundCounts(stating.map(({ event }) => event.id));
    const roundCounts = stating.map(({ event, externalId, stated }) => {
      const decided = roundsDecidedFor(event, stated, calledOff);
      return { event, externalId, decided, stated, held: event.roundCount - (calledOff.get(event.id) ?? 0) };
    });
    const toAdd = roundCounts.filter(({ decided }) => decided.kind === 'ADD');
    const gone = new Set<string>();
    // The listed events a root admin's name, venue or location stands on, read once: each is decided under its
    // lock even where the feed changed nothing, so a feed that now agrees closes the override.
    const overridden = new Set((await this.deps.overrides.standingOverridesOf(listed.flatMap(({ event }) => EVENT_OWN_FACTS.map((fact) => ({ fact, subjectId: event.id })))))
      .map(({ subjectId }) => subjectId));
    const pending = listed.filter(({ event, changed }) => changed.length > 0 || overridden.has(event.id));
    const toldRecently = await this.deps.rescheduleNotices.toldRecently(pending.filter(({ changed }) => changed.includes('startDate')).map(({ event }) => event.id));
    // Every event the loop writes, locked at once in id order (architecture-rules §5), after the
    // Season the caller locked: a unit never holds one event while it waits for another.
    const lockedIds = [...new Set([...pending.map(({ event }) => event.id), ...toAdd.map(({ event }) => event.id)])];
    if (lockedIds.length > 0) await this.deps.scopeLocks.lockEach(AdminOverrideLockScope.SPORT_EVENT, lockedIds);
    // Rounds are added only as decided again under the event's lock: a release, a start moved or
    // rounds written since the read above are seen, as the pending updates read theirs again.
    if (toAdd.length > 0) {
      const toAddIds = toAdd.map(({ event }) => event.id);
      const [lockedEvents, calledOffNow] = await Promise.all([this.deps.sportEvents.findByIds(toAddIds), this.deps.rounds.calledOffRoundCounts(toAddIds)]);
      const lockedNow = new Map(lockedEvents.map((event) => [event.id, event]));
      for (const row of toAdd) {
        const current = lockedNow.get(row.event.id);
        // An event gone by the time its lock is held takes no rounds, and is not reported.
        if (current === undefined) {
          gone.add(row.event.id);
          continue;
        }
        row.decided = roundsDecidedFor(current, row.stated, calledOffNow);
        row.held = current.roundCount - (calledOffNow.get(current.id) ?? 0);
      }
    }
    const additions = toAdd.flatMap(({ event, decided }) => (decided.kind === 'ADD' && !gone.has(event.id) ? [{ sportEventId: event.id, rounds: decided.rounds }] : []));
    // The added rounds and what they move (their locks) in one unit (#3111).
    if (additions.length > 0) {
      await this.deps.derivations.writeAndDerive(async () => {
        await this.deps.rounds.addRounds(additions);
        return { changed: additions.map(({ sportEventId }) => ({ sportEventId, wrote: [EventWrite.ROUNDS_ADDED] })) };
      });
    }
    const changes: ProviderEventDetailsChange[] = [];
    for (const { event, externalId, changed, before, name, fed, update } of pending) {
      const membersToldRecently = changed.includes('startDate') && toldRecently.has(event.id);
      try {
        const written = await this.deps.unitOfWork.runOrUndo(() => this.writeProviderEventUpdate(event, input.providerCode, fed, update, { membersToldRecently }));
        const writtenFields = PROVIDER_DETAIL_FIELDS.filter((field) => written[field] !== undefined);
        if (writtenFields.length === 0) continue;
        changes.push({
          sportEventId: event.id,
          externalId,
          name,
          changed: writtenFields,
          before: Object.fromEntries(writtenFields.map((field) => [field, field in before ? before[field] : eventDetailOf(event, field)])),
          after: Object.fromEntries(writtenFields.map((field) => [field, written[field]])),
          membersToldRecently,
        });
      } catch (error) {
        // One event's update a domain rule refuses is rolled back alone and must not hold back the
        // rest; the next sweep tries it again. Any other failure fails the sync (#3069).
        if (!(error instanceof SportEventError)) throw error;
        this.deps.logger?.error(
          { sportLeagueId: input.sportLeagueId, sportEventId: event.id, externalId, changed, error: error instanceof Error ? error.message : String(error) },
          'Could not keep a synced event current with its provider',
        );
      }
    }
    if (changes.length > 0) {
      this.deps.logger?.info(
        { sportLeagueId: input.sportLeagueId, providerCode: input.providerCode, changes },
        'Kept synced events current with their provider',
      );
    }
    // A start the feed left where it was this run, whose start it governs, has settled (#1735).
    const settledStartEventIds = await this.settledStartEventIds(listed
      .filter(({ event, changed }) => !changed.includes('startDate') && PROVIDER_DETAILS_BY_STATUS[event.status].includes('startDate'))
      .map(({ event }) => event));
    const changedIds = new Set(changes.map(({ sportEventId }) => sportEventId));
    const unchanged = listed.filter(({ event }) => !changedIds.has(event.id)).map(({ event, externalId }) => ({ sportEventId: event.id, externalId, name: event.name }));
    return {
      changes,
      unchanged,
      settledStartEventIds,
      roundCounts: roundCounts.filter(({ event }) => !gone.has(event.id)).map(({ event, externalId, decided, stated, held }) => ({
        sportEventId: event.id, externalId, name: event.name, outcome: decided.kind === 'ADD' ? 'ADDED' as const : decided.kind, stated, held,
      })),
    };
  }

  /**
   * One linked event's update from its provider, in its own unit of work (#3069). The event's lock
   * is taken first (#3285), by the lock-then-read of the standing overrides of its own name,
   * venue and location, and the event is read again under it: the feed's name (where it sets it), venue and location are
   * decided against those overrides (`decideAutoWrite`) and written with what they did to them, in
   * one write, and the overrides they flag or close reach the findings. The other details (the
   * model's name, a format, the dates) go through the admin's path. Answers the details written.
   */
  private async writeProviderEventUpdate(
    listed: SportEvent,
    providerCode: ProviderCode,
    fed: FedEventFacts,
    update: SportEventEdit,
    options: { membersToldRecently: boolean },
  ): Promise<SportEventEdit> {
    const standing = await standingOverridesToWrite(this.deps.overrides, EVENT_OWN_FACTS, { sportEventId: listed.id });
    const event = await this.requireEvent(listed.id);
    const allowed = PROVIDER_DETAILS_BY_STATUS[event.status];
    const decided = [
      ...(fed.name !== undefined && allowed.includes('name') ? [decideEventFact(AdminOverrideFact.EVENT_NAME, standing, event.name, fed.name)] : []),
      ...(allowed.includes('venue') ? [decideEventFact(AdminOverrideFact.EVENT_VENUE, standing, event.venue ?? null, fed.venue)] : []),
      ...(allowed.includes('location') ? [decideEventFact(AdminOverrideFact.EVENT_LOCATION, standing, event.location ?? null, fed.location)] : []),
    ];
    const values: SportEventFactValues = Object.fromEntries(decided.flatMap(({ column, writes }) => (writes === null ? [] : [[column, writes] as const])));
    const effects = decided.flatMap(({ outcome }) => (outcome.effect === null ? [] : [outcome.effect]));
    if (Object.keys(values).length > 0 || effects.length > 0) {
      await this.deps.sportEvents.writeFacts({ sportEventId: event.id, values, enterableFacts: { source: { kind: 'FEED', providerCode }, at: this.now(), overrideEffects: effects } });
    }
    const flags = decided.flatMap(({ override, outcome }) => (override === null || outcome.flag === null ? [] : [{ overrideId: override.id, flag: outcome.flag }]));
    if (flags.length > 0) await this.deps.findings.raiseOverrideFlags({ sportLeagueId: event.sportLeagueId, sportEventId: event.id, flags });
    const closed = effects.flatMap((effect) => (effect.effect === 'CLOSE' ? [effect.overrideId] : []));
    if (closed.length > 0) await this.deps.findings.resolveOfClosedOverrides(closed);
    // The other details: the name the model gives, a format and the dates, as the admin's edit writes them.
    const rest: SportEventEdit = Object.fromEntries(Object.entries(update).filter(([field]) => field !== 'venue' && field !== 'location' && (field !== 'name' || fed.name === undefined)));
    if (Object.keys(rest).length > 0) await this.applyEventUpdate(event.id, rest, options);
    return { ...rest, ...values };
  }

  /**
   * The Season's events an OPEN or ACTIVE contest covers whose id at the league's selected provider
   * mapping its feed's slate no longer lists (#2431), each with whether it has started: under way,
   * or its start passed. Only ids that name one of our events are compared, so a slate's events,
   * found by their slots and holding no id of their own (#2338), are never among them. One read.
   */
  async findCoveredEventsUnlisted(input: {
    sportLeagueSeasonId: string;
    sportLeagueProviderMappingId: string;
    providerEvents: ReadonlyArray<{ externalId: string; idKind: ProviderEventIdKind }>;
  }): Promise<CoveredEventUnlisted[]> {
    const listed = new Set(eventIdsOf(input.providerEvents));
    const covered = await this.deps.sportEvents.findCoveredAtProvider({ sportLeagueSeasonId: input.sportLeagueSeasonId, sportLeagueProviderMappingId: input.sportLeagueProviderMappingId });
    const now = this.now();
    return covered
      .filter((event) => !listed.has(event.externalId))
      .map((event) => ({
        sportEventId: event.sportEventId,
        externalId: event.externalId,
        started: hasSportEventStarted(event, now),
      }));
  }

  /**
   * A root admin's edit of an event: its details and its automatic lifecycle hold. Its dates are
   * not among them: every event plays Season slots, and its dates are its slots' (#2004), which
   * only the sync writes (#2625).
   */
  async updateEvent(sportEventId: string, updates: SportEventAdminUpdate, admin: EventFactAdmin): Promise<SportEventAdminSummary> {
    // The event's own name, venue and location go through their one entry (#3285, #3710): on an
    // event its league's sync keeps, a correction held over the feed, with the admin's note.
    const { name, venue, location, ...rest } = updates;
    await this.deps.eventFacts.enter(sportEventId, { ...(name !== undefined && name !== null && { name }), ...(venue !== undefined && { venue }), ...(location !== undefined && { location }) }, admin, { sendsOtherFields: Object.keys(rest).length > 0 });
    if (Object.keys(rest).length === 0) return this.requireAdminSummary(sportEventId);
    return this.applyEventUpdate(sportEventId, rest, { membersToldRecently: false });
  }

  /**
   * A feed that moved an event's start again inside the email settings' gap told nobody of that
   * move (#1735); once the feed leaves the start where it is, members are told the start it
   * settled on, once. Of the events whose start the feed left where it was, those whose start
   * differs from the one their latest reschedule email told. An event never told of a move, or
   * told its current start, is none of them. One read, however many events: each is told in a job
   * of its own (`tellSettledStart`, #3150).
   */
  private async settledStartEventIds(events: readonly SportEvent[]): Promise<string[]> {
    if (events.length === 0) return [];
    const toldStarts = await this.deps.rescheduleNotices.lastToldStarts(events.map((event) => event.id));
    return events.filter((event) => isToldOtherStart(toldStarts.get(event.id), event)).map((event) => event.id);
  }

  /**
   * The TELL_SETTLED_EVENT_START job (#1735, #3150): tells one event's members the start the feed
   * settled on, on the moved start's one path (a contest the
   * held move already reopened is open, so none reopens again). The event and its told start are
   * read as they stand now: an event gone, never told of a move, or told its current start since
   * the job was queued tells nothing, and the job leaves no row. The same change told twice is one
   * job and one email, by their keys.
   */
  async tellSettledStart(sportEventId: string): Promise<BackgroundJobAnswer> {
    const event = await this.deps.sportEvents.findById(sportEventId);
    if (event === null) return DISCARD_BACKGROUND_JOB;
    const toldStart = (await this.deps.rescheduleNotices.lastToldStarts([sportEventId])).get(sportEventId);
    if (toldStart === undefined || !isToldOtherStart(toldStart, event)) return DISCARD_BACKGROUND_JOB;
    const told = await this.deps.lifecycle.sportEventRescheduledJobs(event, { membersToldRecently: false });
    if (told.jobs.length === 0) return DISCARD_BACKGROUND_JOB;
    // The job answers its follow-ups (#3152): the runner writes them with its outcome.
    return new QueuesJobs(told.jobs, () => {
      told.queued();
      this.deps.logger?.info({ sportEventId: event.id, toldStart: toldStart.toISOString(), startDate: event.startDate.toISOString() }, 'Told members the start a synced event settled on');
      return { changedCount: told.jobs.length };
    });
  }

  /**
   * An event edit, the admin's and the sync's one path. Only the sync moves dates: on an event
   * that plays Season slots it writes the dates its slots give (#2005). A moved start is told to
   * the event's leagues; `membersToldRecently` holds back only its change email (#1735).
   */
  private async applyEventUpdate(
    sportEventId: string,
    updates: SportEventEdit,
    options: { membersToldRecently: boolean },
  ): Promise<SportEventAdminSummary> {
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    const stored = await this.requireEvent(sportEventId);
    const { startDate: startedAt, status, autoLifecycleEnabled } = stored;
    // Whether it changes anything, decided before the write moves the event.
    const changesBoards = editChanges(stored, updates);
    const startDate = updates.startDate ?? startedAt;
    const shiftMs = startDate.getTime() - startedAt.getTime();
    // A moved start's follow-ups are written with the new start (#1464, #1946), so an edit that
    // fails tells nobody and one that lands always tells those its handlers tell.
    const told = shiftMs !== 0
      ? await this.deps.lifecycle.sportEventRescheduledJobs({ id: sportEventId, startDate, status }, { membersToldRecently: options.membersToldRecently })
      : NO_JOBS_FOR_WRITE;
    const written = told;
    // The event and its jobs are one write; the rounds and reminders follow it, not in its
    // transaction: a failure after it leaves the rounds behind the event's new dates. The round
    // writes only reject a round the event lacks, and they read the event's rounds first, so in
    // practice they don't fail here.
    await this.deps.sportEvents.edit(sportEventId, updates, written.jobs.length > 0 ? { jobs: written.jobs } : undefined);
    written.queued();
    // The edit can change what the event's contests' boards show (#1466): a new version of its
    // results, under the event's lock it took first (#3113).
    // An edit that sends every value as it was changes no board, and moves no version.
    if (changesBoards) await this.deps.derivations.afterResults([{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId }]);
    // Switched back on, the event and its slots catch up with the Matches that went on without them (#2013, #3111).
    if (updates.autoLifecycleEnabled === true && !autoLifecycleEnabled) await this.deps.derivations.afterWrite([sportEventId], [EventWrite.LIFECYCLE_RESUMED]);
    if (shiftMs !== 0) {
      await this.deps.rounds.shiftSchedule(sportEventId, shiftMs);
      // A moved start can move when its contests reveal picks: the derivation gives the event a
      // new schedule version (#3114); a kickoff or slot move that moves a lock gets one from the lock step.
      await this.deps.derivations.afterWrite([sportEventId], [EventWrite.EVENT_START_MOVED]);
      await this.deps.contests.recheckReminders({ sportEventId }, this.now());
    }
    return this.requireAdminSummary(sportEventId);
  }

  /**
   * "Release for contests" (#431): DRAFT → SCHEDULED, after which commissioners can build
   * contests on the event and its tiers and prices are locked for good; its status then follows
   * its slots, derived with the release (#3111), so an event released late lands where its slots
   * are (#2049). 409 SPORT_EVENT_NOT_DRAFT once released; 422 SPORT_EVENT_NOT_READY while a ready
   * check that holds every release fails: its field is empty, any active participant has no tier,
   * any tier has no active participant (no entry could pick from it), its prices are not assigned
   * or miss an active participant (#93), for a sport that plays a bracket its bracket is
   * incomplete (#698), or inside its league's automatic release window a slot that pairs by seed
   * lacks seeds. A late release is allowed: it loses only the slots already under way.
   */
  async releaseEvent(sportEventId: string): Promise<SportEventReleaseResult> {
    const summary = await this.requireAdminSummary(sportEventId);
    const { event } = summary;
    if (event.status !== SportEventStatus.DRAFT) {
      this.deps.logger?.warn({ sportEventId, status: event.status }, 'Refused to release a sport event that is not a draft');
      throw new SportEventError(
        `Sport event ${sportEventId} has already been released.`,
        'SPORT_EVENT_NOT_DRAFT',
        409,
      );
    }
    // The checks only the automatic release waits for, and warnings, leave the root admin's judgement alone.
    const checks = await this.releaseChecksFor(summary);
    const consequence = this.releaseConsequenceOf(summary, checks);
    if (consequence === null) {
      const failed = manualReleaseBlockers(checks);
      this.deps.logger?.warn(
        { sportEventId, failedChecks: failed.map((check) => ({ key: check.key, value: check.value })) },
        'Refused to release a sport event that is not ready',
      );
      throw new SportEventError(
        `Sport event ${sportEventId} is not ready to release: ${this.describeFailed(event, failed).join('; ')}.`,
        'SPORT_EVENT_NOT_READY',
        422,
      );
    }
    // The admin's judgement replaces the automatic one: no stored hold outlives the release, which
    // clears it with the status. A release moves the status and then its event follows its slots in
    // the same unit of work (#3117), as the consequence worked out from the draft as read says.
    await this.release(event, { type: 'ROOT_ADMIN' }, null);
    return { sportEventId, consequence };
  }

  /**
   * What a root admin's release of the event does (#3300), or null when it may not be released:
   * not a draft, or a ready check that holds every release fails. The one function that decides
   * whether the release is allowed: the event's root admin read carries its answer and the release
   * answers it. Worked out from the summary and checks already read, so it adds no statement.
   * The event lands at SCHEDULED, then follows its slots when its automatic lifecycle is on (the
   * release's own derivation, #3117). No route takes an event back to DRAFT, so it cannot be
   * undone.
   */
  private releaseConsequenceOf(summary: SportEventAdminSummary, checks: readonly ReleaseCheck[]): EventReleaseConsequence | null {
    const { event, slots, tierSetSlot } = summary;
    if (event.status !== SportEventStatus.DRAFT || manualReleaseBlockers(checks).length > 0) return null;
    const now = this.now();
    const released = { ...event, status: SportEventStatus.SCHEDULED };
    const playable = slots.filter((slot) => slot.status !== SeasonSlotStatus.CANCELLED);
    const slotsStarted = playable.filter((slot) => hasSeasonSlotStarted(slot, event, now)).length;
    const followed = event.autoLifecycleEnabled ? sportEventStatusStepsOfSlots(released.status, slots.map((slot) => slot.status)).at(-1) : undefined;
    return {
      eventBecomes: followed ?? released.status,
      slotsToStart: playable.length - slotsStarted,
      slotsStarted,
      locksTiers: tierSetSlot !== null && isTierSetEditable(event, tierSetSlot, now) && !isTierSetEditable(released, tierSetSlot, now),
      locksSeeds: !areEventSeedsLocked(event) && areEventSeedsLocked(released),
      undoable: false,
    };
  }

  /**
   * One automatic release attempt (#1823), the RELEASE_SPORT_EVENT job's handler: the event is
   * judged again as it stands now. Every ready check passing releases it through the same path as
   * the manual button; any failing holds it as a draft for the next sweep. Either way the result
   * carries every check and its value, and the event keeps the outcome and the failed checks as
   * its latest check (#1847), in place of the one before. An event that has since been released,
   * stopped being synced, or left its league's window is skipped, and its stored check is left as
   * it was.
   */
  async autoReleaseEvent(sportEventId: string): Promise<ReleaseAttemptResult> {
    const event = await this.requireEvent(sportEventId);
    const skipReason = await this.autoReleaseSkipReason(event);
    if (skipReason !== null) {
      this.deps.logger?.info({ action: 'events.autoRelease.skipped', data: { sportEventId, reason: skipReason } }, 'Skipped an automatic event release');
      return { outcome: ReleaseAttemptOutcome.SKIPPED, reason: skipReason };
    }
    const [checks, before] = await Promise.all([
      this.requireAdminSummary(sportEventId).then((summary) => this.releaseChecksFor(summary)),
      this.deps.sportEvents.findAutoReleaseCheck(sportEventId),
    ]);
    const failed = failedReleaseChecks(checks);
    const checkedAt = this.now();
    if (failed.length > 0) {
      const failedChecks = failed.map((check) => check.key);
      await this.deps.sportEvents.recordAutoReleaseCheck(sportEventId, { checkedAt, outcome: AutoReleaseCheckOutcome.HELD, failedChecks });
      const sameHoldAsBefore = before?.outcome === AutoReleaseCheckOutcome.HELD && sameCheckKeys(before.failedChecks, failedChecks);
      this.deps.logger?.info(
        { action: 'events.autoRelease.held', data: { sportEventId, failedChecks, sameHoldAsBefore } },
        'Held an automatic event release: a ready check failed',
      );
      return { outcome: ReleaseAttemptOutcome.HELD, checks, sameHoldAsBefore };
    }
    await this.release(event, { type: 'SYSTEM' }, { checkedAt, outcome: AutoReleaseCheckOutcome.RELEASED, failedChecks: [] });
    this.deps.logger?.info({ action: 'events.autoRelease.released', data: { sportEventId } }, 'Released a sport event automatically');
    return { outcome: ReleaseAttemptOutcome.RELEASED, checks };
  }

  /** Why the event is no longer one to release on its own, or null when it still is. */
  private async autoReleaseSkipReason(event: SportEvent): Promise<ReleaseAttemptSkipReason | null> {
    if (event.status !== SportEventStatus.DRAFT) return ReleaseAttemptSkipReason.NOT_DRAFT;
    if (!isProviderSyncedEvent(event)) return ReleaseAttemptSkipReason.NOT_SYNCED;
    const [sportLeague, slots] = await Promise.all([
      this.deps.sportLeagues.findById(event.sportLeagueId),
      this.deps.sportEvents.findSlots([event.id]).then((byEvent) => byEvent.get(event.id) ?? []),
    ]);
    const days = sportLeague?.isActive ? sportLeague.autoReleaseDaysBeforeStart : null;
    if (days === null) return ReleaseAttemptSkipReason.AUTO_RELEASE_OFF;
    // The window opens before the event's next slot still to start (#2049); with none ahead it never does.
    const now = this.now();
    if (sportLeague === null || !isWithinAutoReleaseWindow(nextSlotToStart(slots, event, sportLeague.timeZone, now), days, now)) return ReleaseAttemptSkipReason.OUTSIDE_WINDOW;
    return null;
  }

  /**
   * DRAFT → SCHEDULED through the one status path, whether a root admin (ROOT_ADMIN) or the sweep
   * (SYSTEM) released it, with the automatic release check it leaves as the event's latest;
   * runs its derivation (#3117).
   */
  private async release(held: SportEvent, actor: SportEventStatusTransitionActor, autoReleaseCheck: AutoReleaseCheck | null): Promise<void> {
    const sportEventId = held.id;
    const { sportEvent } = await this.deps.lifecycle.applySportEventStatusTransition({
      sportEventId,
      toStatus: SportEventStatus.SCHEDULED,
      actor,
      release: { autoReleaseCheck },
      held,
    });
    // A draft does not follow its slots, so a late release catches up with the Matches played
    // while it was held (#2049), in the release's unit of work (#3111).
    await this.deps.derivations.afterWrite([sportEventId], [EventWrite.LIFECYCLE_RESUMED], [sportEvent]);
    this.deps.logger?.info({ sportEventId }, 'Released sport event for contests');
  }

  /**
   * Deletes an event with its rounds, tiers and field. 409 EVENT_HAS_CONTESTS while any contest runs
   * on it.
   */
  async deleteEvent(sportEventId: string): Promise<void> {
    await this.requireEvent(sportEventId);
    const contests = (await this.deps.sportEvents.countContests([sportEventId])).get(sportEventId) ?? 0;
    if (contests > 0) {
      throw new SportEventError(
        `Sport event ${sportEventId} has ${contests} contest(s) and cannot be deleted.`,
        'EVENT_HAS_CONTESTS',
        409,
      );
    }
    await this.deps.sportEvents.delete(sportEventId);
    this.deps.logger?.info({ sportEventId }, 'Deleted sport event');
  }

  /**
   * What a draft event still needs before it can be released, in the words the release refusal
   * uses ("its field is not loaded"); empty when it is ready. The "event still in draft" email
   * lists them.
   */
  async releaseBlockersOf(sportEventId: string): Promise<string[]> {
    const summary = await this.requireAdminSummary(sportEventId);
    return this.describeFailed(summary.event, failedReleaseChecks(await this.releaseChecksFor(summary)));
  }

  /** The event's ready checks as it stands now (#1823): its admin counts, its release facts and its bracket. */
  private async releaseChecksFor(summary: SportEventAdminSummary): Promise<ReleaseCheck[]> {
    const { event, slots } = summary;
    const pairsBySeed = slots.some((slot) => pairingNeedsSeeds(slot.pairing));
    const [facts, bracketBlockers, sportLeague] = await Promise.all([
      this.deps.sportEvents.findReleaseFacts({
        id: event.id,
        sportLeagueId: event.sportLeagueId,
        pairsBySeed,
        format: event.format ?? null,
      }),
      eventPlaysMatches(event) ? this.deps.bracket.releaseBlockers(event) : Promise.resolve(null),
      this.deps.sportLeagues.findById(event.sportLeagueId),
    ]);
    const now = this.now();
    return evaluateReleaseChecks({
      now,
      nextSlotStart: sportLeague === null ? null : nextSlotToStart(slots, event, sportLeague.timeZone, now),
      autoReleaseDays: pairsBySeed && sportLeague?.isActive === true ? sportLeague.autoReleaseDaysBeforeStart : null,
      pairsBySeed,
      unseededParticipantCount: facts.unseededParticipantCount,
      emptySeatCount: facts.emptySeatCount,
      unnamedSeedGroups: facts.unnamedSeedGroups,
      scheduledRoundCount: facts.scheduledRoundCount,
      participantCount: summary.participantCount,
      untieredParticipantCount: summary.adminCounts.untieredParticipantCount,
      emptyTierNumbers: summary.adminCounts.emptyTierNumbers,
      isPriced: (summary.tierSetSlot?.pricing ?? null) !== null,
      unpricedParticipantCount: summary.adminCounts.unpricedParticipantCount,
      bracketBlockers,
      contestSetupCount: facts.contestSetupCount,
      rosterSetupCount: facts.rosterSetupCount,
      format: event.format === undefined || facts.formatScored === null ? null : { format: event.format, scored: facts.formatScored },
    });
  }

  private describeFailed(event: SportEvent, failed: readonly ReleaseCheck[]): string[] {
    const { participant } = sportVocabulary(eventSportDefinition(event));
    return failed.flatMap((check) => describeFailedReleaseCheck(check, participant));
  }

  /** A root admin's summary, with a DRAFT event's ready checks. */
  private async withReleaseChecks(summary: SportEventAdminSummary): Promise<SportEventAdminSummary> {
    if (summary.event.status !== SportEventStatus.DRAFT) return summary;
    const releaseChecks = await this.releaseChecksFor(summary);
    return { ...summary, releaseChecks, releaseConsequence: this.releaseConsequenceOf(summary, releaseChecks) };
  }

  /** A released event with the counts a reader of it needs: a DRAFT is not found, as only a root admin sees drafts (#431). */
  async requireReleasedSummary(sportEventId: string): Promise<SportEventSummary> {
    return onlyOne(await this.summarize([await this.requireReleasedEvent(sportEventId)]), 'event summary');
  }

  /** Any event, a draft too, with a root admin's counts and its release checks: what a root admin reads (#431). */
  async requireAdminSummaryWithReleaseChecks(sportEventId: string): Promise<SportEventSummary> {
    const [summary, nameSource] = await Promise.all([
      this.summarizeForAdmin([await this.requireEvent(sportEventId)]).then((summaries) => onlyOne(summaries, 'event summary')),
      this.deps.eventFacts.nameSourceOf(sportEventId),
    ]);
    return { ...await this.withReleaseChecks(summary), nameSetBy: nameSource?.setBy ?? null };
  }

  /** The event with a root admin's counts: what every admin action answers with. */
  async requireAdminSummary(sportEventId: string): Promise<SportEventAdminSummary> {
    return onlyOne(await this.summarizeForAdmin([await this.requireEvent(sportEventId)]), 'event summary');
  }

  /**
   * The event, one read and no counts: the guard for a read or action that needs only to know the
   * event exists (#1198). A draft too: a root admin's read or action.
   */
  async requireEvent(sportEventId: string): Promise<SportEvent> {
    const event = await this.deps.sportEvents.findById(sportEventId);
    if (!event) throw eventNotFound(sportEventId);
    return event;
  }

  /** A released event, one read and no counts: a DRAFT is not found, as only a root admin sees drafts (#431). */
  async requireReleasedEvent(sportEventId: string): Promise<SportEvent> {
    const event = await this.requireEvent(sportEventId);
    if (event.status === SportEventStatus.DRAFT) throw eventNotFound(sportEventId);
    return event;
  }

  /**
   * The event, when it is a test event no provider feeds by `kinds` (#2074, #3290,
   * domain-model-concepts §4 *Not in the model*): one that covers a test slot and whose league's
   * syncs of those kinds read no provider. Results, pairings and scores come only from the feed, so
   * the admin result routes write them only on such a test event, which the test-data loader and
   * the journeys score through them; a test event loaded as documents takes its facts from them,
   * and a root admin's edit of one is an override. One read: 404 EVENT_NOT_FOUND for no event, 409
   * SPORT_EVENT_FED_BY_DOCUMENTS on a test event whose `kinds` its documents load, 409
   * SPORT_EVENT_NOT_TEST_DATA on any other event.
   */
  async requireTestEvent(sportEventId: string, kinds: readonly ProviderSyncKind[]): Promise<void> {
    await this.requireTestDataSource(sportEventId, kinds, '');
  }

  /**
   * `requireTestEvent`, with its refusals, answering who writes the test event's kickoffs and
   * period scores (#3281): root admin `userId`, through a test-event route.
   */
  async requireTestDataSource(sportEventId: string, kinds: readonly ProviderSyncKind[], userId: string): Promise<TestDataFactSource> {
    const state = await this.deps.sportEvents.findHandEntryState(sportEventId);
    if (state === null) throw eventNotFound(sportEventId);
    const source = testDataSourceOf(state, kinds, userId);
    if (source !== null) return source;
    throw state.testEvent ? fedByDocuments(sportEventId) : notTestEvent(sportEventId);
  }

  /**
   * Creates new editions in a fixed number of queries, however many (#1253): the events in one
   * insert, then every event's rounds and default tiers in one insert each. A new event has no
   * field, no contests and every tier empty, so its summary is built from what was written
   * rather than read back.
   */
  private async createEditions(
    sportLeague: SportLeague,
    editions: readonly NewEdition[],
    /** The Season slots the editions cover (a test event's one), for their summaries. */
    slots: readonly SportLeagueSeasonSlot[] = [],
  ): Promise<SportEventAdminSummary[]> {
    if (editions.length === 0) return [];
    let events: SportEvent[];
    // Each new event's slots and Games lock once its creator derives it (`EventWrite.EVENT_CREATED`, #3078, #3111).
    const ids = editions.map(() => randomUUID());
    try {
      events = await this.deps.sportEvents.createMany(editions.map((edition) => edition.event), { ids });
    } catch (error) {
      if (isSlotConflict(error)) throw new SportEventError('That slot already has an event.', 'SEASON_SLOT_TAKEN', 409);
      throw error;
    }
    // A new edition can be the one an event page offers, whichever write made it (a sync, a document
    // load, a test event): the public event pages are cleared once its unit of work commits (#1181, #3874).
    this.deps.cdn.invalidate([PublicReadPath.EVENT_PAGES]);
    // Each event's rounds are played in its slots, read back in play order (#2006): one read for them all.
    const slotsByEvent = await this.deps.sportEvents.findSlots(events.map((event) => event.id));
    const schedules = events.map((event, index) => ({
      sportEventId: event.id,
      rounds: roundsInSlots(editions[index]?.rounds ?? [], slotsByEvent.get(event.id) ?? []),
    }));
    await this.deps.rounds.createSchedules(schedules);
    const tiersByEvent = await this.deps.tiers.createDefaultTiers(sportLeague, events.map((event) => event.id));
    const offeredContestTypes = (await this.deps.templates.findOfferedContestTypes([sportLeague.id])).get(sportLeague.id) ?? [];
    return events.map((event, index): SportEventAdminSummary => {
      const made = tiersByEvent.get(event.id);
      const tiers = made?.tiers ?? [];
      return {
        // Its round count is the rounds just written (#2008), as a read back would count them.
        event: { ...event, roundCount: schedules[index]?.rounds.length ?? 0 },
        participantCount: 0,
        tierCount: tiers.length,
        // A new event has no field yet, so its tiers are all empty.
        tierSizes: tiers.map(() => 0),
        tierSetSlot: made?.slot ?? null,
        // A new event is a draft, and a player set is built only once it is released (#2030).
        tierSets: (made?.holding ?? []).map((slot) => ({ slot, setKind: TierSetKind.FIELD, tierCount: tiers.length, tierSizes: null })),
        offeredContestTypes,
        slots: slots.filter((slot) => editions[index]?.event.seasonSlotIds?.includes(slot.id)),
        adminCounts: {
          untieredParticipantCount: 0,
          unpricedParticipantCount: 0,
          emptyTierNumbers: tiers.map((tier) => tier.tierNumber),
          contestCount: 0,
        },
      };
    });
  }

  /**
   * New events' summaries with their slots as they stand after the write's derivation (#3117): one
   * read of the events' Season slots, whose locks the tier-set slots carry too, as a read of the
   * summary gives them.
   */
  private async withSlotsNow(summaries: readonly SportEventAdminSummary[]): Promise<SportEventAdminSummary[]> {
    if (summaries.length === 0) return [];
    const slotsByEvent = await this.deps.sportEvents.findSlots(summaries.map(({ event }) => event.id));
    return summaries.map((summary) => {
      const slots = slotsByEvent.get(summary.event.id) ?? [];
      const locksAt = new Map(slots.map((slot) => [slot.id, slot.locksAt]));
      const withLock = (slot: SportEventTierSlot): SportEventTierSlot => ({ ...slot, locksAt: locksAt.get(slot.seasonSlotId) ?? slot.locksAt });
      return {
        ...summary,
        slots,
        tierSetSlot: summary.tierSetSlot === null ? null : withLock(summary.tierSetSlot),
        tierSets: summary.tierSets.map((set) => ({ ...set, slot: withLock(set.slot) })),
      };
    });
  }

  /** The sport league and the sport it belongs to. */
  private async resolveSportLeague(sportLeagueId: string): Promise<{ sportLeague: SportLeague; sport: Sport }> {
    const sportLeague = await this.deps.sportLeagues.findById(sportLeagueId);
    if (!sportLeague) {
      throw new SportEventError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    }
    const sport = (await this.deps.sports.findById(sportLeague.sportId))?.sport;
    // The sport league's sport is a foreign key: none is a broken row (a 500).
    if (sport === undefined) {
      throw new Error(`Sport league ${sportLeagueId} belongs to no known sport.`);
    }
    return { sportLeague, sport };
  }

  private now(): Date {
    return this.deps.now();
  }

  /**
   * The counts every reader of an event needs, its slots and its slots' tier sets (#2044): a fixed
   * number of reads for the whole list.
   */
  private async summarize(events: SportEvent[]): Promise<SportEventSummary[]> {
    const ids = events.map((event) => event.id);
    const [participants, slots, holdingSlots, offered] = await Promise.all([
      this.deps.sportEvents.countParticipants(ids),
      this.deps.sportEvents.findSlots(ids),
      this.deps.tiers.holdingSlots(ids),
      this.deps.templates.findOfferedContestTypes(events.map((event) => event.sportLeagueId)),
    ]);
    const tierSetSlots = new Map(events.flatMap((event): Array<[string, SportEventTierSlot]> => {
      const tierSetSlot = tierSetSlotOf(holdingSlots.get(event.id)?.field ?? []);
      return tierSetSlot === undefined ? [] : [[event.id, tierSetSlot]];
    }));
    const fieldSlotIds = [...holdingSlots.values()].flatMap((holding) => holding.field.map((slot) => slot.id));
    const playerSlotIds = [...holdingSlots.values()].flatMap((holding) => holding.player.map((slot) => slot.id));
    // Both kinds of set are counted in one read, and sized in one more: a player set costs no extra statement.
    const counts = await this.deps.sportEvents.countTiers([...new Set([...fieldSlotIds, ...playerSlotIds])], [TierSetKind.FIELD, TierSetKind.PLAYER]);
    const tiers = counts.get(TierSetKind.FIELD) ?? new Map<string, number>();
    const playerTiers = counts.get(TierSetKind.PLAYER) ?? new Map<string, number>();
    // The tier-set slot is one of the holding slots, so its tiers are already counted; so are the player sets'.
    const sizes = await this.deps.tiers.tierSizesOfSets([
      { setKind: TierSetKind.FIELD, slotIds: [...tierSetSlots.values()].map((slot) => slot.id) },
      { setKind: TierSetKind.PLAYER, slotIds: playerSlotIds },
    ], counts);
    const tierSizes = sizes.get(TierSetKind.FIELD) ?? new Map<string, number[]>();
    const playerTierSizes = sizes.get(TierSetKind.PLAYER) ?? new Map<string, number[]>();
    return events.map((event) => {
      const holding = holdingSlots.get(event.id) ?? { field: [], player: [] };
      const tierSetSlot = tierSetSlots.get(event.id) ?? null;
      return {
        event,
        participantCount: participants.get(event.id) ?? 0,
        tierCount: tierSetSlot === null ? 0 : tiers.get(tierSetSlot.id) ?? 0,
        tierSizes: tierSetSlot === null ? [] : tierSizes.get(tierSetSlot.id) ?? [],
        tierSetSlot,
        tierSets: [
          ...holding.field.map((slot) => ({ slot, setKind: TierSetKind.FIELD, tierCount: tiers.get(slot.id) ?? 0, tierSizes: null })),
          ...holding.player.map((slot) => ({ slot, setKind: TierSetKind.PLAYER, tierCount: playerTiers.get(slot.id) ?? 0, tierSizes: playerTierSizes.get(slot.id) ?? [] })),
        ],
        slots: slots.get(event.id) ?? [],
        offeredContestTypes: offered.get(event.sportLeagueId) ?? [],
        adminCounts: null,
      };
    });
  }

  /** Every reader's counts and a root admin's own. */
  private async summarizeForAdmin(events: SportEvent[]): Promise<SportEventAdminSummary[]> {
    const ids = events.map((event) => event.id);
    const [summaries, contests] = await Promise.all([
      this.summarize(events),
      this.deps.sportEvents.countContests(ids),
    ]);
    // An event covering no slot has no set: its counts are the empty set's.
    const firstSlots = summaries.flatMap((summary) => (summary.tierSetSlot === null ? [] : [summary.tierSetSlot]));
    const firstSlotIds = firstSlots.map((slot) => slot.id);
    const [untiered, unpriced, emptyTiers] = await Promise.all([
      this.deps.sportEvents.countUntieredActiveParticipants(firstSlots),
      this.deps.sportEvents.countUnpricedActiveParticipants(firstSlots),
      this.deps.sportEvents.findEmptyTierNumbers(firstSlotIds),
    ]);
    return summaries.map((summary) => {
      const slotId = summary.tierSetSlot?.id;
      return {
        ...summary,
        adminCounts: {
          untieredParticipantCount: slotId === undefined ? 0 : untiered.get(slotId) ?? 0,
          unpricedParticipantCount: slotId === undefined ? 0 : unpriced.get(slotId) ?? 0,
          emptyTierNumbers: slotId === undefined ? [] : emptyTiers.get(slotId) ?? [],
          contestCount: contests.get(summary.event.id) ?? 0,
        },
      };
    });
  }
}

/** One new edition to create: the event, and its round schedule. */
interface NewEdition {
  event: SportEventCreate;
  rounds: readonly SportEventRoundSchedule[];
}

/** The ids of the provider events that name one of our events (#2338): a slate's names none. */
function eventIdsOf(providerEvents: ReadonlyArray<{ externalId: string; idKind: ProviderEventIdKind }>): string[] {
  return providerEvents.flatMap((providerEvent) => (providerEvent.idKind === ProviderEventIdKind.EVENT ? [providerEvent.externalId] : []));
}

/** The event's ids at one provider, as the adapter keys it: one at most, since an event has one id per provider. */
function externalIdsAt(event: SportEvent, providerCode: ProviderCode): string[] {
  return event.providerMappings.filter((mapping) => mapping.providerCode === providerCode).map((mapping) => mapping.externalId);
}

/** Whether every one of an event's slots is two sides meeting (#2043), so each is one round of it (#2355). */
function playsHeadToHead(slots: ReadonlyArray<{ matchFormat: MatchFormat }>): boolean {
  return slots.every((slot) => slot.matchFormat === MatchFormat.HEAD_TO_HEAD);
}

/**
 * A provider event as a new edition, with the provider's id for it (#2004), on the Season slots its
 * games matched (#2005): its dates are those slots', which are their games'. Its rounds are its
 * sessions where it lists them; one per slot of a head-to-head event over several (#2355); for a
 * head-to-head event in one slot the rounds its feed states there, else one (#3653); else the
 * feed's round count on sequential days, so `rounds` always matches the rounds created; never a
 * guessed count.
 */
function providerEdition(
  input: Omit<ProviderEventDetail, 'name'> & {
    /** The name it takes (`syncedEventName`, else the feed's own name for one of our events); null for a week event (#2314). */
    name: string | null;
    externalId: string;
    sportLeagueId: string;
    sportLeagueSeasonId: string;
    providerCode: ProviderCode;
    rounds?: number;
    /** The free slots its games matched, at least one, each with its games' span and its definition's match format. */
    plays: ReadonlyArray<{ seasonSlotId: string; startsAt: Date; endsAt: Date; endsAtPrecision: StartPrecision; matchFormat: MatchFormat }>;
    /** The other free slots of a one-event competition, which no game has reached yet; they date nothing. */
    unplayedSeasonSlotIds?: readonly string[];
    /** The sessions it plays as Rounds, numbered, for an event that lists sessions (#2045); at least one. */
    sessionRounds?: ReadonlyArray<SessionRound<ProviderSession>>;
  },
): NewEdition {
  const dates = eventDatesFromSlots(input.plays);
  if (dates === null) throw new Error(`Provider event ${input.externalId} matched no slot.`);
  // An event over several slots has a round per slot (#2355). A head-to-head event in one slot
  // plays there the rounds its feed states, a draw's seven in one place (#3653), else one: two
  // sides meet in it. A field's rounds are the feed's, and the import makes none before the feed lists them.
  const roundCount = playsHeadToHead(input.plays) ? (input.plays.length === 1 ? input.rounds ?? 1 : 1) : input.rounds;
  if (input.sessionRounds === undefined && roundCount === undefined) throw new Error(`Provider event ${input.externalId} lists no rounds.`);
  const schedule = input.sessionRounds !== undefined
    ? input.sessionRounds.map(({ roundNumber, session }) => ({ roundNumber, scheduledDate: session.startsAt }))
    // A draw's rounds in one place start with the slot until its games date them (#3653).
    : playsHeadToHead(input.plays) ? slotRoundSchedule(roundCount ?? 1, dates.startDate) : dailyRoundSchedule(roundCount ?? 0, dates.startDate);
  return {
    event: {
      // A slate's id names none of our events (#2338): its events are found by their slots.
      ...(input.idKind === ProviderEventIdKind.EVENT && { providerRef: { providerCode: input.providerCode, externalId: input.externalId } }),
      name: input.name,
      venue: input.venue ?? undefined,
      ...(input.location !== null && { location: input.location }),
      ...(input.format !== undefined && { format: input.format }),
      startDate: dates.startDate,
      ...(dates.end !== null && { end: dates.end }),
      sportLeagueId: input.sportLeagueId,
      sportLeagueSeasonId: input.sportLeagueSeasonId,
      autoLifecycleEnabled: true,
      seasonSlotIds: [...input.plays.map((play) => play.seasonSlotId), ...(input.unplayedSeasonSlotIds ?? [])],
    },
    rounds: schedule,
  };
}

/** An event as the events sync names it: fed by that sync. */
const FED_BY_EVENTS_SYNC: HandEntryState = { testEvent: false, fedKinds: EVENT_FACT_SYNC_KINDS };

/**
 * The name the model gives the event a slot's group makes (`eventNameSourceOf`, the one rule):
 * undefined where the feed's own name for the event stands (a tournament). The events sync is what
 * feeds the event it names, a test slot's included (#3290).
 */
function syncedEventName(slot: SyncSeasonSlot): ModelEventName | undefined {
  // The sync reads one slot at a time: a ONE_EVENT competition's event is named by the competition
  // alone, a test slot's too (#3747), by its competition's own grouping, never the one it groups by.
  const source = eventNameSourceOf(slot.competitionGrouping === EventGrouping.EVENT_PER_SLOT
    ? { handEntry: FED_BY_EVENTS_SYNC, eventGrouping: slot.competitionGrouping, slotKind: slot.slotKind, slotName: slot.slotName }
    : { handEntry: FED_BY_EVENTS_SYNC, eventGrouping: slot.competitionGrouping, competitionName: slot.competitionName });
  switch (source.setBy) {
    case EventNameSetBy.COMPETITION:
    case EventNameSetBy.SLOT_DEFINITION:
      return { name: source.name };
    case EventNameSetBy.FEED:
    case EventNameSetBy.ADMIN:
      return undefined;
  }
}

/**
 * The free slots of a one-event competition beside the matched ones (#2182): every slot of its
 * group that no event plays and this import has not taken. None for an event-per-slot group.
 */
function oneEventSlotsBeside(matched: readonly SyncSeasonSlot[], slots: readonly SyncSeasonSlot[], taken: ReadonlySet<string>): SyncSeasonSlot[] {
  const groups = new Set(matched.filter((slot) => slot.eventGrouping === EventGrouping.ONE_EVENT).map(eventGroupOf));
  return slots.filter((slot) => groups.has(eventGroupOf(slot)) && slot.sportEventId === null && !taken.has(slot.seasonSlotId));
}

/**
 * The event groups matched slots are in (`eventGroupOf`, #2182), each once: those with no
 * rest-of-phase slot first, then in the order first matched. A linked event holding no slot yet goes to the first (#2154), so
 * a playoff's own event is never taken for the rest of its phase.
 */
function eventGroupsOf(matched: ReadonlyArray<{ slot: SyncSeasonSlot }>, groupOf: (slot: SyncSeasonSlot) => string): string[] {
  const rest = new Set(matched.flatMap(({ slot }) => (slot.restOfPhase ? [groupOf(slot)] : [])));
  const all = [...new Set(matched.map(({ slot }) => groupOf(slot)))];
  return [...all.filter((id) => !rest.has(id)), ...all.filter((id) => rest.has(id))];
}

/**
 * Why a provider event not yet linked makes no event (#1821, #2005), or null when it makes one:
 * its start has passed; its games matched no slot; no template lists a slot they matched, or a
 * free slot the event would take beside them (`beside`, a one-event competition's later rounds); or
 * every such listed slot already has an event. Slots a rating window names (`ratingSlotIds`)
 * are made whatever their start and template, when the games matched no other slot (#2030). An event starts at its slots' first game, so
 * once its games match a slot its start is theirs, not the provider event's: a slate whose games
 * are placed by date window starts long before its first windowed game (#2012).
 */
function unplayableReason(
  providerEvent: Pick<ProviderEventDetail, 'startDate'>,
  matched: ReadonlyArray<{ slot: SyncSeasonSlot; play: Pick<ProviderSlotPlay, 'startsAt'> }>,
  free: readonly SyncSeasonSlot[],
  beside: readonly SyncSeasonSlot[],
  now: Date,
  ratingSlotIds: ReadonlySet<string>,
): ProviderSeasonImport['skipped'][number]['reason'] | null {
  const startDate = matched.length === 0
    ? providerEvent.startDate
    : new Date(Math.min(...matched.map(({ play }) => play.startsAt.getTime())));
  // A slot a rating window names is made for its Games, which have been played (#2030, 26.4): only
  // that waives the start and the template, and nothing else does.
  const forRating = matched.length > 0 && matched.every(({ slot }) => ratingSlotIds.has(slot.seasonSlotId));
  if (!forRating && providerEventStarted({ startDate }, now)) return 'ALREADY_STARTED';
  if (matched.length === 0) return 'NO_SLOT';
  const listed = (slot: SyncSeasonSlot) => slot.coveredByTemplate || forRating;
  // A one-event competition's event also takes its free rounds, those no event plays yet
  // (`oneEventSlotsBeside`): a template listing one of them lists the event, though its first games
  // are a round none lists, such as a play-in before the playoffs (#2778). An event whose start has
  // passed was refused above, so a stale Season's played rounds never make one.
  if (!matched.some(({ slot }) => listed(slot)) && !beside.some(listed)) return 'NO_TEMPLATE';
  if (!free.some(listed) && !beside.some(listed)) return 'SLOT_TAKEN';
  return null;
}

/** The provider's details that differ from the event's; a venue, location or end it does not send is no change. */
function providerDetailUpdates(
  event: SportEvent,
  providerEvent: ProviderEventDetail,
  modelName: ModelEventName | undefined,
): Pick<SportEventEdit, 'name' | 'venue' | 'location' | 'startDate' | 'end' | 'format'> {
  // The model's name where it gives one, none for a week event (#2314); else the feed's, which a
  // feed that sends none leaves as it is.
  const name = modelName === undefined ? providerEvent.name ?? event.name : modelName.name;
  return {
    // A format the feed names replaces the stored one (#2430); a feed that names none keeps it.
    ...(providerEvent.format !== undefined && providerEvent.format !== event.format && { format: providerEvent.format }),
    ...(name !== event.name && { name }),
    ...(providerEvent.venue !== null && providerEvent.venue !== (event.venue ?? null) && { venue: providerEvent.venue }),
    ...(providerEvent.location !== null && providerEvent.location !== (event.location ?? null) && { location: providerEvent.location }),
    ...(providerEvent.startDate.getTime() !== event.startDate.getTime() && { startDate: providerEvent.startDate }),
    ...(providerEvent.end !== null && !sameEnd(providerEvent.end, event) && { end: providerEvent.end }),
  };
}

/** Whether an end and its precision are the event's stored ones (#3570). */
function sameEnd(end: StartWithPrecision, event: Pick<SportEvent, 'endDate' | 'endDatePrecision'>): boolean {
  return end.at.getTime() === event.endDate?.getTime() && end.precision === event.endDatePrecision;
}

/** A detail of an event as the sync's change row states it (#3283): its end with its precision. */
function eventDetailOf(event: SportEvent, field: ProviderEventDetailsChange['changed'][number]): unknown {
  if (field !== 'end') return event[field];
  return event.endDate === undefined ? null : { at: event.endDate, precision: event.endDatePrecision };
}

/**
 * Whether a provider event's start has passed (#1821), the one test every path that creates an
 * event from a provider applies: such an event is never created. A start of exactly now counts
 * as started, as `hasSportEventStarted` counts it.
 */
function providerEventStarted(providerEvent: Pick<ProviderEventDetail, 'startDate'>, now: Date): boolean {
  return providerEvent.startDate.getTime() <= now.getTime();
}

/** Whether two sets of failed check keys are the same, whatever their order. */
function sameCheckKeys(left: readonly ReleaseCheckKey[], right: readonly ReleaseCheckKey[]): boolean {
  return left.length === right.length && left.every((key) => right.includes(key));
}

function notTestEvent(sportEventId: string): SportEventError {
  return new SportEventError(`Sport event ${sportEventId} is no test event its own results are entered on: its results come only from its feed or its loaded documents.`, 'SPORT_EVENT_NOT_TEST_DATA', 409);
}

/** A test event whose facts its loaded documents set: the documents, or one value's own entry, correct them (#3290). */
function fedByDocuments(sportEventId: string): SportEventError {
  return new SportEventError(`Sport event ${sportEventId} is a test event whose results its loaded documents set: load a corrected document, or correct one value through its own entry.`, 'SPORT_EVENT_FED_BY_DOCUMENTS', 409);
}

function eventNotFound(sportEventId: string): SportEventError {
  return new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
}

/** Whether an edit sends any value other than the event's own (#3113): an edit that sends them all as they were changes nothing. */
function editChanges(event: SportEvent, updates: SportEventEdit): boolean {
  const differs = (sent: unknown, stored: unknown) => sent !== undefined && (sent instanceof Date && stored instanceof Date ? sent.getTime() !== stored.getTime() : sent !== stored);
  if (differs(updates.name, event.name) || differs(updates.venue, event.venue ?? null) || differs(updates.location, event.location ?? null)) return true;
  if (differs(updates.format, event.format) || differs(updates.startDate, event.startDate) || differs(updates.autoLifecycleEnabled, event.autoLifecycleEnabled)) return true;
  if (updates.end === undefined) return false;
  if (updates.end === null) return event.endDate !== undefined;
  return event.endDate?.getTime() !== updates.end.at.getTime() || event.endDatePrecision !== updates.end.precision;
}
