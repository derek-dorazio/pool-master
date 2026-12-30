import { expectDefined } from './expect-defined';
import { testDomainEvents } from './domain-events';
import type { ContestSetAsk, EventSetSlotReads } from '../../packages/core-api/src/modules/events/event-set-slot-reader';
import type { FieldRatingsReads } from '../../packages/core-api/src/modules/events/field-ratings-reader';
import type { DomainEvents } from '../../packages/core-api/src/modules/domain-events';
import { SeasonSlotDatesService } from '../../packages/core-api/src/modules/events/season-slot-dates-service';
/**
 * An in-memory implementation of the event-core and FIELD Game ports (#236, #622, #2008), for
 * service tests that assert what a service leaves behind rather than which repository
 * calls it made (testing-rules §1D, the plan's test layering). The Prisma adapters
 * behind the same ports are tested against Postgres in sport-event-repositories.integration.
 *
 * Deliberately simple: ids are sequential, "all or none" writes validate every row
 * before applying any, and orderings follow each port's documented contract.
 */

import { gameReadersOver, inMemoryMatchReads } from './in-memory-match-reads';
import { unexercised } from './unexercised';
import { previousEditionIdsAmong } from './sport-event-rows';
import type {
  CoveredProviderEvent,
  SportLeagueParticipantProviderMappingRepository,
  ParticipantAtProvider,
  SportLeagueParticipantRepository,
  SportEventCreate,
  SportEventParticipantCreate,
  SportEventParticipantPatch,
  FieldGameRepository,
  FieldSideResult,
  SportEventParticipantRepository,
  BracketSeatRepository,
  SportEventSlotParticipantValuationRepository,
  ScoringFieldRow,
  FieldRowWithHandValues,
  GameSideScoreWrite,
  MatchSideTeam,
  SportEventRoundMatchGameRepository,
  SportEventRoundMatchRepository,
  SportEventRoundMatchWrite,
  FeedBracketWrite,
  SportEventRepository,
  ProviderDefinitionMappingRepository,
  SlotPlayWriter,
  SportLeagueSeasonRepository,
  SportEventRoundRepository,
  SportEventRoundSchedule,
  SportEventSlotTierDefinition,
  ValuedSlot,
  HandTierPlacement,
  TierAssignment,
  SportEventSlotTierRepository,
  SportEventEdit,
  SportLeagueRepository,
  SportRepository,
  PlatformPricingProfileRepository,
  PlatformTierProfileRepository,
  EventSeasonReader,
  SportEventContestReader,
} from '@poolmaster/shared/db';
import type { AdminOverrideEntry, SeasonSlotTeam } from '@poolmaster/shared/db';
import { TEST_PROVIDER_ROWS } from './balldontlie-provider-rows';
import { sportEventReadsOf, type WholeSportEvent } from './sport-event-reads';
import { sportLeagueReadsOf, type WholeSportLeague } from './sport-league-reads';
import type { SportEventBracketServiceDeps } from '../../packages/core-api/src/modules/events/sport-event-bracket-service';
import type { SportEventServiceDeps } from '../../packages/core-api/src/modules/events/service';
import type { SyncSlotsReads } from '../../packages/core-api/src/modules/events/sync-slots-reader';
import { EventGamesReader } from '../../packages/core-api/src/modules/events/event-games-reader';
import { EventFactEntries } from '../../packages/core-api/src/modules/events/event-fact-entries';
import { AdminOverrideEntries } from '../../packages/core-api/src/modules/admin-overrides/admin-entry';
import { factAt } from './standing-overrides';
import { AdminOverrideStatus, type AdminOverrideFact, type AdminOverrideKey, type AdminOverrideScope, type StandingAdminOverride, isInField } from '@poolmaster/shared/domain';
import { type CompetitionFormat, ContestType, type HandEntryState, StartPrecision, sportEventEndsBy, type StartWithPrecision, eventSlotSets, contestPlayerSetSlot, contestTierSetSlot, type ContestSetSlot, EventGrouping, eventNameOf, compareMatchPlaces, compareInPlayOrder, LeaguePhase, type PlayOrderSlot, slotTierLayoutOf, MatchEnding, MatchFormat, nextSlotToStart, SeasonSlotStatus, SeriesFormat, SlotKind, SlotPairing, SlotWindowStatus, type SlotWindow, type CalendarWeek, type ProviderCode, ProviderSyncKind, ProviderSyncStart, syncProviderOf, isScheduledGameDueForScores, gameKickoffWithPrecisionOf, type ProviderEventRef, type ProviderEventScope, type SportEventProviderMapping, vendorPlace, HomeAway, isMatchDecided, isRoundCalledOff, isRoundOfMatchesCalledOff, MatchSideOutcome, MatchStatus, PeriodKind, PeriodKindOrder, Sport, FieldOrderBasis, TierProfileType, SportEventParticipantStatus, SPORT_EVENT_INITIAL_STATUS, TierSetKind, type TierSetTemplateListing, homeAwayOf } from '@poolmaster/shared/domain';
import { sportEventSlots, sportPlay } from './sport-play';
import type {
  AutoReleaseCheck,
  BackgroundJobRequest,
  SportLeagueParticipant,
  SportLeagueParticipantProviderMapping,
  SportConfig,
  SportEventRoundMatchResults,
  SportEventRoundMatchGame,
  SportEventParticipant,
  SportEventParticipantStanding,
  SportEventSlotParticipantValuation,
  SportEventRound,
  SportEventRoundSlot,
  SlotPeriods,
  SportEventSlotTier,
  SportEventShownTierSlot,
  SportEventTierSlot,
  SlotPricing,
  SlotTierSettings,
  BudgetPricingProfile,
  PlatformPricingProfile,
  PlatformTierProfile,
  SportLeagueSeasonSlot,
  EqualGroupsLayout,
  TierRange,
  ProviderPlace,
} from '@poolmaster/shared/domain';
import { sportRowKeys } from './sport-rows';
import { OPEN_CHAMPIONSHIP_YEARS } from './open-championship-years';
import type { EventReleaseFactsReads } from '../../packages/core-api/src/modules/events/event-release-facts-reader';

const T0 = new Date('2026-01-01T00:00:00.000Z');

/** A round's slot as the round read gives it (#2006). */
function roundSlotOf({ id, slotDefinitionId, name, slotKind, weekNumber, seriesGames, seriesFormat, pairing }: SportLeagueSeasonSlot, periods: SlotPeriods | null, isNeutralSite: boolean): SportEventRoundSlot {
  return { seasonSlotId: id, slotDefinitionId, name, slotKind, weekNumber, seriesGames, seriesFormat, pairing, canEndTied: false, isNeutralSite, squaresEligible: true, periods, tiebreakerMatchId: null };
}

/** A Game read back, as a database hands it: a copy, its side results in side order. */
function copyGame(game: SportEventRoundMatchGame): SportEventRoundMatchGame {
  return {
    ...game,
    sides: [...game.sides].sort((left, right) => left.sideNumber - right.sideNumber).map((side) => ({ ...side })),
    sideResults: [...game.sideResults]
      .sort((left, right) => left.sideNumber - right.sideNumber)
      .map((result) => ({
        ...result,
        periodScores: [...result.periodScores]
          .sort((left, right) => PeriodKindOrder.orderIndex[left.kind] - PeriodKindOrder.orderIndex[right.kind] || left.periodNumber - right.periodNumber)
          .map((period) => ({ ...period })),
      })),
  };
}

/** A match read back: a copy, with its sides and its Games in order. */
function copyMatch(match: SportEventRoundMatchResults): SportEventRoundMatchResults {
  return {
    ...match,
    sides: [...match.sides].sort((left, right) => left.sideNumber - right.sideNumber).map((side) => ({ ...side })),
    games: [...match.games].sort((left, right) => left.gameNumber - right.gameNumber).map(copyGame),
  };
}

/** A Game with each side's score written, where it played when given, and its shoot-out or none (as the Prisma adapter's writeSideScores). */
function withSideScores(match: SportEventRoundMatchResults, game: SportEventRoundMatchGame, scores: readonly (GameSideScoreWrite & { homeAway?: HomeAway })[]): SportEventRoundMatchGame {
  const results = [...game.sideResults];
  let sides = game.sides;
  for (const { sideNumber, score, shootoutScore, homeAway } of scores) {
    // Where the side plays is the Game's side row's: kept when the write leaves it out, NONE for a side first written here.
    sides = [...sides.filter((each) => each.sideNumber !== sideNumber), { sideNumber, homeAway: homeAway ?? sides.find((each) => each.sideNumber === sideNumber)?.homeAway ?? HomeAway.NONE }]
      .sort((left, right) => left.sideNumber - right.sideNumber);
    const side = match.sides.find((each) => each.sideNumber === sideNumber);
    if (!side) throw new Error('unknown side');
    const index = results.findIndex((result) => result.sideNumber === sideNumber);
    const stored = index === -1 ? { sportEventRoundMatchSideId: side.id, sideNumber, score: null, position: null, startPosition: null, scoreToPar: null, periodsCompleted: null, status: null, periodScores: [] } : results[index];
    const written = {
      ...stored,
      score,
      periodScores: [
        ...stored.periodScores.filter((period) => period.kind !== PeriodKind.SHOOTOUT),
        ...(shootoutScore === null ? [] : [{ kind: PeriodKind.SHOOTOUT, periodNumber: 1, score: shootoutScore }]),
      ],
    };
    if (index === -1) results.push(written);
    else results[index] = written;
  }
  return { ...game, sides, sideResults: results };
}

/** The profiles every in-memory sport league names (#1844); `platformTierProfileRepo` and `platformPricingProfileRepo` serve them. */
export const IN_MEMORY_PLATFORM_TIER_PROFILE_ID = 'tier-profile-default';
export const IN_MEMORY_PLATFORM_PRICING_PROFILE_ID = 'pricing-profile-default';
/** The lock profile every in-memory sport league names. */
const IN_MEMORY_PLATFORM_LOCK_PROFILE_ID = 'lock-profile-default';

function stamp<T extends object>(row: T): T & { createdAt: Date; updatedAt: Date } {
  return { createdAt: T0, updatedAt: T0, ...row };
}

function nullable<T>(value: T | null | undefined): T | undefined {
  return value === null ? undefined : value;
}

/** The picks side of the bracket service (#720) for an event no entry has picked: no spread is ever locked. */
export const NO_PICKS_ON_EVENT: Pick<SportEventBracketServiceDeps, 'predictions'> = {
  predictions: { hasAnyOnMatch: async () => false },
};

/** An event with no Season seats: no team enters a reseeded round on a bye (#2749). */
export const NO_BRACKET_SEATS: Pick<SportEventBracketServiceDeps, 'seats'> = {
  seats: { findSlotSeats: async () => [] },
};

/** A bracket with no override on its Games and no slot tiebreaker chosen: a reload keeps nothing in place (#3500). */
export const NO_HELD_MATCHES: Pick<SportEventBracketServiceDeps, 'held'> = {
  held: { overrides: { overridesOnGames: async () => [] }, tiebreakers: { findTiebreakerGameIds: async () => [] } },
};

/**
 * An event's own name and venue (#3285) in a unit test: their one entry over the store's events,
 * with the overrides it opens kept in memory, read by the entry and the events sync alike.
 */
export function eventOwnFacts(sportEvents: Pick<SportEventRepository, 'findRowById' | 'findNameShape' | 'writeFacts' | 'markScheduleChanged'>, domainEvents: Pick<DomainEvents, 'collect'> = testDomainEvents()): Pick<SportEventServiceDeps, 'eventFacts' | 'overrides' | 'findings' | 'eventRows'> & { opened: StandingAdminOverride[] } {
  const opened: StandingAdminOverride[] = [];
  const overrides = {
    standingOverridesToWrite: async (scope: AdminOverrideScope, facts: readonly AdminOverrideFact[]) => opened.filter((row) => facts.includes(row.fact) && 'sportEventId' in scope && 'sportEventId' in row.where && row.where.sportEventId === scope.sportEventId),
    standingOverridesOf: async (keys: readonly AdminOverrideKey[]) => opened.filter((row) => keys.some((key) => key.fact === row.fact && key.subjectId === row.subjectId)),
  };
  const open = async (entry: AdminOverrideEntry): Promise<StandingAdminOverride> => {
        const row: StandingAdminOverride = {
          id: `event-override-${String(opened.length + 1)}`,
          ...factAt(entry.subject.fact, { sportEventId: entry.subject.subjectId }),
          kind: entry.kind,
          status: AdminOverrideStatus.OPEN,
          subjectId: entry.subject.subjectId,
          enteredByUserId: entry.enteredByUserId,
          enteredAt: entry.enteredAt,
          note: entry.note,
          keptAgainstFeedValue: null,
          heldFeedValue: null,
          heldFeedValueAt: null,
        };
        opened.push(row);
        return row;
  };
  const entries = new AdminOverrideEntries({
    years: OPEN_CHAMPIONSHIP_YEARS,
    overrides: {
      lockScope: async () => undefined,
      open,
      openMany: async (many) => { for (const entry of many) await open(entry); },
      closeByAdmin: async () => false,
      closeManyByAdmin: async () => [],
    },
  });
  return {
    eventFacts: new EventFactEntries({ sportEvents, overrides, entries, domainEvents, now: () => new Date() }),
    overrides,
    findings: { raiseOverrideFlags: async () => undefined, resolveOfClosedOverrides: async () => 0 },
    eventRows: UNCONTENDED_EVENT_ROWS.eventRows,
    opened,
  };
}

/** One process, no other writer: an event's row lock has nothing to wait for (#3555, #3506). */
export const UNCONTENDED_EVENT_ROWS: { eventRows: Pick<SportEventRepository, 'lockForWrite'> } = {
  eventRows: { lockForWrite: async () => undefined },
};

/** A bracket writer's lock rule in a unit test (#3376): its new Games lock five minutes before kickoff, in UTC. */
export const UTC_BRACKET_LOCK_RULE: Pick<SportEventBracketServiceDeps, 'lockRules'> = {
  lockRules: { findRule: async () => ({ timeZone: 'UTC', profile: { leadMinutes: 5, fallbackDaysBefore: 0, fallbackMinuteOfDay: 12 * 60 } }) },
};

/** The sport league of an event or participant made without one. */
const UNPLACED_SPORT_LEAGUE_ID = 'sport-league-unplaced';
/** The Season every league in the store is in unless a test adds another (#2003). */
export const IN_MEMORY_SEASON_ID = 'season-2026';
const IN_MEMORY_SEASON_YEAR = 2026;

/** The mapping the sync writes for a provider's event, read with the provider's name. */
export function providerMappingOf(ref: ProviderEventRef): SportEventProviderMapping {
  const providerCode = ref.providerCode;
  return { providerCode, providerName: TEST_PROVIDER_ROWS[providerCode].name, externalId: ref.externalId };
}

/** Every source, odds first: the order every seeded profile but the NFL's lists (#2160). */
export const ODDS_FIRST: readonly FieldOrderBasis[] = [FieldOrderBasis.ODDS, FieldOrderBasis.SEED, FieldOrderBasis.RANKING];

export class InMemorySportEvents {
  private sequence = 0;
  sports: SportConfig[] = [];
  sportLeagues: WholeSportLeague[] = [];
  /** The profiles sport leagues name (#1844): golf's six tiers of ten, and Standard pricing. */
  platformTierProfiles: PlatformTierProfile[] = [stamp({ id: IN_MEMORY_PLATFORM_TIER_PROFILE_ID, code: 'TIERS_6_OF_10', name: '6 tiers of 10', description: 'A profile for this test.', sources: [...ODDS_FIRST], type: TierProfileType.EQUAL_GROUPS, tierCount: 6, tierSize: 10, lastTier: 'ALL_REMAINING' as const, lastTierMax: null })];
  platformPricingProfiles: PlatformPricingProfile[] = [stamp({ id: IN_MEMORY_PLATFORM_PRICING_PROFILE_ID, code: 'STANDARD', name: 'Standard', description: 'A profile for this test.', sources: [...ODDS_FIRST], salaryCap: 50_000, unit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 4 })];
  participants: SportLeagueParticipant[] = [];
  /** Participants a Season roster holds at a position no field picks (#3715): this world keeps no roster rows, so a test names them. */
  notPickable = new Set<string>();
  mappings: SportLeagueParticipantProviderMapping[] = [];
  events: WholeSportEvent[] = [];
  /** Each event's latest automatic release check (#1847); absent when none is stored. */
  autoReleaseChecks = new Map<string, AutoReleaseCheck>();
  /** Each event's `resultsVersion` (#3113), where a results step moved it. */
  resultsVersions = new Map<string, number>();
  scheduleVersions = new Map<string, number>();
  /** The events' field versions (#3688), as `markFieldChanged` moves them. */
  fieldVersions = new Map<string, number>();
  contestsByEvent = new Map<string, number>();
  /** The Season slots each event covers, as `findSlots` answers them (#2004); a test sets them. */
  slotsByEvent = new Map<string, SportLeagueSeasonSlot[]>();
  /** The phase of each Season slot a test places outside the regular season, by id; a slot a test leaves out is REGULAR. */
  slotPhases = new Map<string, LeaguePhase>();
  /** Season slots a test event can be made on (`addTestSlot`), as `seasonRepo().findSlot` reads them. */
  seasonSlots: Array<SportLeagueSeasonSlot & { sportLeagueId: string; sportLeagueSeasonId: string }> = [];
  /** Each Season slot's periods, from its definition (#2047), by its id; a slot a test leaves out keeps no score by period. */
  slotPeriods = new Map<string, SlotPeriods>();
  /** The Season slots whose definition says neutral site (#2154), by id; a slot a test leaves out is played at home. */
  neutralSiteSlots = new Set<string>();
  /** Each event's feed scope, as a test sets it: its Season's provider id and each slot's code (#2341). */
  feedScopes = new Map<string, ProviderEventScope>();
  /** The games confirmed on each event's slots (#2349), by event id: `findPlacedGames`. */
  placedGames = new Map<string, Array<{ seasonSlotId: string; providerGameId: string }>>();
  /**
   * Each Season's events open or live contests cover, by its id, as a test sets them (#2431):
   * contest coverage is Postgres's, tested in the repository test.
   */
  coveredAtProvider = new Map<string, CoveredProviderEvent[]>();
  /**
   * The events the cutoff read answers, as a test sets them (#2913): which events are under way or
   * past their start with a contest at its cutoff is Postgres's, tested in the repository test.
   */
  coveredAtCutoff = new Set<string>();

  /** An event's hand-entry state, as `findHandEntryState` answers it: its slots' test flags and its own fed kinds. */
  private handEntryStateOf(id: string): HandEntryState | null {
    const event = this.events.find((each) => each.id === id);
    return event === undefined ? null : { testEvent: (this.slotsByEvent.get(id) ?? []).some((slot) => slot.isTestData), fedKinds: event.kindSyncProviders.map((each) => each.syncKind) };
  }

  /**
   * A Season slot of the league's current Season (#2004): a test slot unless `isTestData` is
   * false, starting `startsAt`. Answers its id.
   */
  /** A slot as `compareInPlayOrder` reads it: in its phase's one competition (`slotPhases`). */
  private playPlaceOf(slot: SportLeagueSeasonSlot): PlayOrderSlot {
    const phase = this.slotPhases.get(slot.id) ?? LeaguePhase.REGULAR;
    return { ...slot, competitionOrderIndex: 1, phase };
  }

  addTestSlot(sportLeague: Pick<WholeSportLeague, 'id' | 'currentSeasonId'>, startsAt: Date, overrides: Partial<SportLeagueSeasonSlot & { sportLeagueSeasonId: string }> = {}): string {
    const id = this.id('season-slot');
    this.seasonSlots.push({
      id, slotDefinitionId: 'slot-definition', key: 'TEST_EVENT', slotKind: SlotKind.TOURNAMENT, weekNumber: null, name: null,
      // Locked at its start, as a lock profile with no lead would place it.
      startsAt, endsAt: null, locksAt: startsAt, status: SeasonSlotStatus.SCHEDULED, statusSetAt: null, seriesFormat: SeriesFormat.SINGLE_GAME, seriesGames: 1, pairing: SlotPairing.FIXED,
      isTestData: true, label: id, window: null, sportLeagueId: sportLeague.id, sportLeagueSeasonId: sportLeague.currentSeasonId ?? IN_MEMORY_SEASON_ID,
      ...overrides,
      // A slot with no start has no precision; one given a start was dated with its time.
      startsAtPrecision: overrides.startsAtPrecision ?? ((overrides.startsAt === undefined ? startsAt : overrides.startsAt) === null ? null : StartPrecision.DATE_TIME),
      // Likewise its end (#3570).
      endsAtPrecision: overrides.endsAtPrecision ?? (overrides.endsAt == null ? null : StartPrecision.DATE_TIME),
    });
    return id;
  }

  /** The place each synced slot's definition is mapped by, as `findSyncSlots` reads it (#2005, #2442). */
  slotProviderPlaces = new Map<string, ProviderPlace>();
  /** The synced slots an active contest template lists (#2005). */
  templateCoveredSlotIds = new Set<string>();
  /** The league's NAME_PATTERN mappings, as `findSlotNamePatterns` reads them (#2011). */
  slotNamePatterns: Array<{ slotDefinitionId: string; pattern: string }> = [];
  /** The tournament code each Season slot was linked to by name (#2011). */
  slotLinks = new Map<string, string>();
  /** The slot definitions a template lists, so a Season slot created by name is covered (#2011). */
  templateCoveredDefinitionIds = new Set<string>();
  /** Slot definitions whose phase the Season lacks: a name match on one makes no Season slot (#2011). */
  definitionsWithoutSeasonPhase = new Set<string>();

  /**
   * A synced Season slot of the league's current Season (#2005), with no dates yet, mapped by
   * `place` (a string is a vendor id) and listed by a template unless `covered` is false. Answers its id.
   */
  addSyncSlot(sportLeague: Pick<WholeSportLeague, 'id' | 'currentSeasonId'>, place: ProviderPlace | string | null, options: { covered?: boolean } = {}): string {
    const id = this.addTestSlot(sportLeague, new Date(0), { isTestData: false, label: null, startsAt: null });
    if (place !== null) this.slotProviderPlaces.set(id, typeof place === 'string' ? vendorPlace(place) : place);
    if (options.covered ?? true) this.templateCoveredSlotIds.add(id);
    return id;
  }

  /** The synced slots placed by date window, each with its window or none (#2012). */
  slotWindows = new Map<string, SlotWindow | null>();
  /** A CALENDAR_WEEK slot's week by the global rule, as the real reader computes it from its competition's first game (#2142). */
  slotCalendarWeeks = new Map<string, CalendarWeek>();

  /** Each synced slot's Season competition, where a test sets one; every other slot is in its Season's one competition. */
  slotCompetitions = new Map<string, string>();

  /** Each Season competition's proper name, where a test sets one (#2154). */
  competitionNames = new Map<string, string>();
  /** Each Season competition's event grouping (#2182), by its id; EVENT_PER_SLOT when unset, as a tour's slots each make their own event. */
  competitionGroupings = new Map<string, EventGrouping>();

  /** The synced slots matched REST_OF_PHASE (#2154): their window takes the games no other slot places. */
  restOfPhaseSlotIds = new Set<string>();
  /** The feed ids of each conference slot's teams for the Season (#2052); a slot not listed names no conference. */
  slotConferenceTeams = new Map<string, ReadonlySet<string>>();

  /** The provider game ids the sync placed in each Season slot (#2154), by slot id. */
  placedGameIds = new Map<string, string[]>();

  /** A synced slot placed by date window, with `window` or none, listed by a template (#2012). Answers its id. */
  addWindowSlot(sportLeague: Pick<WholeSportLeague, 'id' | 'currentSeasonId'>, key: string, window: SlotWindow | null): string {
    const id = this.addSyncSlot(sportLeague, null);
    const slot = this.seasonSlots.find((candidate) => candidate.id === id);
    if (slot) Object.assign(slot, { key, window });
    this.slotWindows.set(id, window);
    return id;
  }

  /** The session types each league provider mapping plays as Rounds (#2045), by the mapping's id. */
  readonly sessionTypesByMapping = new Map<string, string[]>();
  /** The formats a provider mapping scores (#2430), by mapping id; a mapping with none scores none. */
  readonly scoredFormatsByMapping = new Map<string, CompetitionFormat[]>();
  /** The formats a sport league's selected provider scores (#2430), as a release reads them, by sport league id. */
  readonly scoredFormatsByLeague = new Map<string, CompetitionFormat[]>();
  /** A Season slot's definition's match format, where a test states one; else by its kind. */
  readonly slotMatchFormats = new Map<string, MatchFormat>();
  /** Season slots whose event placed a Game with a kickoff in them (#2689): the sync's plays no longer date them. */
  readonly slotsDatedByGames = new Set<string>();
  /** Provider mappings whose provider names our own keys (`Provider.namesOurKeys`): the only ones whose sync reaches test slots (#3290). */
  readonly mappingsNamingOurKeys = new Set<string>();

  /** The provider data owner's read of the name patterns (#2011). */
  slotNamePatternRepo(): Pick<ProviderDefinitionMappingRepository, 'findSlotNamePatterns'> {
    return { findSlotNamePatterns: async () => [...this.slotNamePatterns] };
  }

  /** The Season's slots as the events sync places games in them. */
  syncSlots(): SyncSlotsReads {
    const ownerOf = (slotId: string) => [...this.slotsByEvent.entries()].find(([, slots]) => slots.some((each) => each.id === slotId))?.[0] ?? null;
    const reads: Pick<SyncSlotsReads, 'findSyncSlots' | 'findTestSyncSlots'> = {
      // As the reader: placed by their own id alone, each an event of its own, and only for a provider naming our keys.
      findTestSyncSlots: async (sportLeagueSeasonId, sportLeagueProviderMappingId) => (this.mappingsNamingOurKeys.has(sportLeagueProviderMappingId) ? this.seasonSlots : [])
        .filter((slot) => slot.sportLeagueSeasonId === sportLeagueSeasonId && slot.isTestData)
        .sort((left, right) => compareText(left.id, right.id))
        .map((slot) => ({
          seasonSlotId: slot.id,
          slotDefinitionId: slot.slotDefinitionId,
          key: slot.key,
          slotKind: slot.slotKind,
          slotName: slot.name,
          providerPlace: vendorPlace(slot.id),
          linkedCode: null,
          coveredByTemplate: this.templateCoveredSlotIds.has(slot.id) || this.templateCoveredDefinitionIds.has(slot.slotDefinitionId),
          datedByGames: this.slotsDatedByGames.has(slot.id),
          sportEventId: ownerOf(slot.id),
          seasonCompetitionId: this.slotCompetitions.get(slot.id) ?? `competition-of-${slot.sportLeagueSeasonId}`,
          competitionName: this.competitionNames.get(this.slotCompetitions.get(slot.id) ?? '') ?? null,
          eventGrouping: EventGrouping.EVENT_PER_SLOT,
          competitionGrouping: this.competitionGroupings.get(this.slotCompetitions.get(slot.id) ?? '') ?? EventGrouping.EVENT_PER_SLOT,
          testSlot: true,
          restOfPhase: false,
          startsAt: slot.startsAt,
          startsAtPrecision: slot.startsAtPrecision,
          endsAt: slot.endsAt, endsAtPrecision: slot.endsAt === null ? null : StartPrecision.DATE_TIME,
          status: slot.status,
          matchFormat: this.slotMatchFormats.get(slot.id) ?? (slot.slotKind === SlotKind.TOURNAMENT ? MatchFormat.FIELD : MatchFormat.HEAD_TO_HEAD),
          placedByWindow: false,
          window: null,
          conferenceTeams: null,
          confirmedGameIds: new Set<string>(),
          calendarWeek: null,
        })),
      findSyncSlots: async (sportLeagueSeasonId) => this.seasonSlots
        .filter((slot) => slot.sportLeagueSeasonId === sportLeagueSeasonId && !slot.isTestData)
        // By id, as the reader answers them.
        .sort((left, right) => compareText(left.id, right.id))
        .map((slot) => ({
          seasonSlotId: slot.id,
          slotDefinitionId: slot.slotDefinitionId,
          key: slot.key,
          slotKind: slot.slotKind,
          slotName: slot.name,
          providerPlace: this.slotProviderPlaces.get(slot.id) ?? null,
          linkedCode: this.slotLinks.get(slot.id) ?? null,
          coveredByTemplate: this.templateCoveredSlotIds.has(slot.id) || this.templateCoveredDefinitionIds.has(slot.slotDefinitionId),
          datedByGames: this.slotsDatedByGames.has(slot.id),
          sportEventId: ownerOf(slot.id),
          seasonCompetitionId: this.slotCompetitions.get(slot.id) ?? `competition-of-${slot.sportLeagueSeasonId}`,
          competitionName: this.competitionNames.get(this.slotCompetitions.get(slot.id) ?? '') ?? null,
          eventGrouping: this.competitionGroupings.get(this.slotCompetitions.get(slot.id) ?? '') ?? EventGrouping.EVENT_PER_SLOT,
          competitionGrouping: this.competitionGroupings.get(this.slotCompetitions.get(slot.id) ?? '') ?? EventGrouping.EVENT_PER_SLOT,
          testSlot: false,
          restOfPhase: this.restOfPhaseSlotIds.has(slot.id),
          startsAt: slot.startsAt,
          startsAtPrecision: slot.startsAtPrecision,
          endsAt: slot.endsAt, endsAtPrecision: slot.endsAt === null ? null : StartPrecision.DATE_TIME,
          status: slot.status,
          // As the migrations set the definitions: a tournament ranks a field, every other slot is a meeting.
          matchFormat: this.slotMatchFormats.get(slot.id) ?? (slot.slotKind === SlotKind.TOURNAMENT ? MatchFormat.FIELD : MatchFormat.HEAD_TO_HEAD),
          placedByWindow: this.slotWindows.has(slot.id),
          window: this.slotWindows.get(slot.id) ?? null,
          conferenceTeams: this.slotConferenceTeams.get(slot.id) ?? null,
          confirmedGameIds: new Set(this.placedGameIds.get(slot.id) ?? []),
          calendarWeek: this.slotCalendarWeeks.get(slot.id) ?? null,
        })),
    };
    return {
      ...reads,
      // As the reader: the scheduled slots with a start, and the week slots, the test slots last.
      findTimedStartSlots: async (...at) => (await reads.findSyncSlots(...at))
        .filter((slot) => slot.status === SeasonSlotStatus.SCHEDULED && slot.startsAt !== null)
        .map(({ status, startsAt, startsAtPrecision, linkedCode, providerPlace }) => ({ status, startsAt, startsAtPrecision, linkedCode, providerPlace })),
      findWeekPollSlots: async (...at) => [...await reads.findSyncSlots(...at), ...await reads.findTestSyncSlots(...at)]
        .filter((slot) => slot.slotKind === SlotKind.WEEK)
        .map(({ seasonSlotId, slotKind, status, startsAt, providerPlace, sportEventId, datedByGames }) => ({ seasonSlotId, slotKind, status, startsAt, providerPlace, sportEventId, datedByGames })),
    };
  }

  /** The Season slot reads an event create makes, and the events sync's slot writes. */
  seasonRepo(): Pick<SportLeagueSeasonRepository, 'findScoredFormats' | 'linkNameMatchedSlots' | 'recordSyncedSlots' | 'setSlotGames' | 'findSlotStarts'> & Pick<SlotPlayWriter, 'takeSlots'> {
    const ownerOf = (slotId: string) => [...this.slotsByEvent.entries()].find(([, slots]) => slots.some((each) => each.id === slotId))?.[0] ?? null;
    return {
      findScoredFormats: async (sportLeagueProviderMappingId) => [...(this.scoredFormatsByMapping.get(sportLeagueProviderMappingId) ?? [])],
      linkNameMatchedSlots: async ({ sportLeagueId, sportLeagueSeasonId, links, creates }) => {
        const taken = new Set(this.slotLinks.values());
        const link = (seasonSlotId: string, code: string) => {
          if (this.slotLinks.has(seasonSlotId) || taken.has(code)) return;
          this.slotLinks.set(seasonSlotId, code);
          taken.add(code);
        };
        for (const each of links) link(each.seasonSlotId, each.code);
        const competitionMissing: string[] = [];
        for (const create of creates) {
          if (this.definitionsWithoutSeasonPhase.has(create.slotDefinitionId)) {
            competitionMissing.push(create.slotDefinitionId);
            continue;
          }
          const id = this.addTestSlot({ id: sportLeagueId, currentSeasonId: sportLeagueSeasonId }, new Date(0), {
            isTestData: false, label: null, startsAt: null, slotDefinitionId: create.slotDefinitionId, key: create.slotDefinitionId, sportLeagueSeasonId,
          });
          link(id, create.code);
        }
        return { competitionMissing };
      },
      setSlotGames: unexercised('SportLeagueSeasonRepository.setSlotGames'),
      // Read only where a root admin's start fill stands (#3498), which these tests stand none.
      findSlotStarts: unexercised('SportLeagueSeasonRepository.findSlotStarts'),
      recordSyncedSlots: async ({ slotDates, confirmedWindows, jobs }) => {
        // The moved dates' follow-ups are written with them, as the adapter writes them (#3884).
        this.backgroundJobs.push(...jobs);
        for (const slotId of confirmedWindows) {
          const window = this.slotWindows.get(slotId);
          if (window) this.slotWindows.set(slotId, { ...window, status: SlotWindowStatus.CONFIRMED });
        }
        // A slot whose start moved since the writer read it keeps it, as the adapter's compare and set does (#3909).
        const skippedSeasonSlotIds: string[] = [];
        for (const change of slotDates) {
          const slot = this.seasonSlots.find((candidate) => candidate.id === change.seasonSlotId);
          if (!slot) continue;
          if (slot.startsAt?.getTime() !== change.read.startsAt?.getTime() || slot.startsAtPrecision !== change.read.startsAtPrecision) {
            skippedSeasonSlotIds.push(slot.id);
            continue;
          }
          Object.assign(slot, { startsAt: change.startsAt, startsAtPrecision: change.startsAtPrecision, endsAt: change.endsAt, endsAtPrecision: change.endsAtPrecision });
        }
        return { skippedSeasonSlotIds };
      },
      takeSlots: async (slots) => {
        for (const row of slots) {
          const slot = this.seasonSlots.find((candidate) => candidate.id === row.seasonSlotId);
          if (!slot || ownerOf(slot.id) !== null) continue;
          this.slotsByEvent.set(row.sportEventId, [...(this.slotsByEvent.get(row.sportEventId) ?? []), slot]);
        }
      },
    };
  }
  picksByEntry = new Map<string, number>();
  roundRows: SportEventRound[] = [];
  field: SportEventParticipant[] = [];
  /** Each event slot's team tier set (#2044); in the store an event slot's id is its Season slot's. */
  tierRows: SportEventSlotTier[] = [];
  valuationRows: SportEventSlotParticipantValuation[] = [];
  /** What each event slot's set was last tiered and priced with, by slot id; absent until it is. */
  slotTierSettings = new Map<string, SlotTierSettings>();
  slotPricings = new Map<string, SlotPricing>();
  standingRows: SportEventParticipantStanding[] = [];
  /** When the feed called each event's play final (`FieldResultsApply.feedFinalAt`), by event id; first call kept, as the adapter keeps it. */
  feedFinalAtByEvent = new Map<string, Date>();
  /** Each round's FIELD Match status, by round id, once it has one (written results or a cancelled call, 18.A). */
  fieldMatchStatusByRound = new Map<string, MatchStatus>();
  /**
   * Each competitor's side result in its event's FIELD Games (#2008): a race's one Game, a golf
   * round's, with the round and the Game's status it is read with.
   */
  fieldSideRows: Array<FieldSideResult & { sportEventId: string; sportEventRoundId: string; gameCompletedAt: Date | null }> = [];
  /** Each match with its sides and its Games (#2007, #2046). */
  matchRows: SportEventRoundMatchResults[] = [];
  /** Every match's Games (#2007): read from `matchRows`, where they are kept. */
  get gameRows(): SportEventRoundMatchGame[] {
    return this.matchRows.flatMap((match) => match.games);
  }
  gameMappings: Array<{ sportEventRoundMatchGameId: string; providerCode: string; externalId: string }> = [];
  /** The jobs each status move or edit wrote with it (#1448, #1464). */
  backgroundJobs: BackgroundJobRequest[] = [];
  /** Active contest setups each sport league offers (#1823); a league not listed offers one. */
  contestSetupCounts = new Map<string, number>();
  /** Each event's tiered and budget setups, by event id; an event not listed has one. */
  rosterSetupCounts = new Map<string, number>();
  /** Each event's empty bracket seats (#2182), by event id; an event not listed has no seats. */
  emptySeatCounts = new Map<string, number>();
  /** Each seated event's seated teams (#2971), by event id: the participants its seats hold. */
  seatedTeams = new Map<string, Set<string>>();
  /** Each event's competition's seed groups (10h.2f), as a test sets them: what a test bracket names by code. */
  eventSeedGroups = new Map<string, { id: string; code: string; name: string }[]>();
  /** Each Season's championship year (#2003), which an event reads through its Season. */
  seasonYears = new Map<string, number>([[IN_MEMORY_SEASON_ID, IN_MEMORY_SEASON_YEAR]]);

  id(prefix: string): string {
    this.sequence += 1;
    return `${prefix}-${this.sequence}`;
  }

  // --- Fixtures ---------------------------------------------------------------------

  addSport(sport: SportConfig['sport']): SportConfig {
    const row: SportConfig = stamp({ id: this.id('sport'), sport, ...sportRowKeys(sport) });
    this.sports.push(row);
    return row;
  }

  addSportLeague(sportId: string, name = 'PGA Tour'): WholeSportLeague {
    const play = sportPlay(this.sports.find((row) => row.id === sportId)?.sport ?? Sport.GOLF);
    const sportLeague = stamp({ id: this.id('sport-league'), sportId, name, urlSegment: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), ...play, platformTierProfileId: IN_MEMORY_PLATFORM_TIER_PROFILE_ID, platformPricingProfileId: IN_MEMORY_PLATFORM_PRICING_PROFILE_ID, platformScoringProfileId: null, platformRatingProfileId: null, platformLockProfileId: IN_MEMORY_PLATFORM_LOCK_PROFILE_ID, playerPlatformTierProfileId: null, matchPeriodLayout: null, noun: null, displayOrder: null, currentSeasonId: IN_MEMORY_SEASON_ID, timeZone: 'UTC', isActive: true, syncProviders: [], autoReleaseDaysBeforeStart: 7 });
    this.sportLeagues.push(sportLeague);
    return sportLeague;
  }

  /**
   * A participant of the sport's first sport league (#1853: every participant belongs to one), or
   * of `overrides.sportLeagueId`. A sport with no league yet places the participant in the league an
   * event made by `addEvent` defaults to, so a field and its feed lookups agree.
   */
  /**
   * A participant of the sport's first league. `externalId` also maps it to that BALLDONTLIE feed
   * id (#2040: a feed id lives only on the participant's provider mapping).
   */
  addParticipant(sportId: string, name: string, { externalId, ...overrides }: Partial<SportLeagueParticipant> & { externalId?: string } = {}): SportLeagueParticipant {
    const sportLeagueId = this.sportLeagues.find((league) => league.sportId === sportId)?.id ?? UNPLACED_SPORT_LEAGUE_ID;
    const participant: SportLeagueParticipant = stamp({
      id: this.id('participant'), sportLeagueId, name, participantType: 'INDIVIDUAL', status: 'ACTIVE',
      ranking: null, ...overrides,
    });
    this.participants.push(participant);
    if (externalId !== undefined) {
      this.mappings.push(stamp({
        id: this.id('mapping'), providerId: TEST_PROVIDER_ROWS.BALLDONTLIE.id, providerName: TEST_PROVIDER_ROWS.BALLDONTLIE.name,
        participantId: participant.id, sportLeagueId, participantType: participant.participantType, externalId, mappedAt: participant.createdAt,
      }));
    }
    return participant;
  }

  /** The sport league a participant belongs to, for binding a provider mapping in that league. */
  leagueOf(participantId: string): string {
    return (this.participants.find((row) => row.id === participantId) as SportLeagueParticipant).sportLeagueId;
  }

  /** Moves a participant into a sport league, with a ranking there. */
  affiliate(sportLeagueId: string, participantId: string, ranking: number | null = null): void {
    Object.assign(this.participants.find((row) => row.id === participantId) as SportLeagueParticipant, { sportLeagueId, ranking });
  }

  /**
   * An event, by default on a placeholder sport league and in no slot.
   * Pass `sportLeagueId` (and `sportLeagueSeasonId`, `slotDefinitions`) to place it on a real one;
   * its championship year is its Season's.
   */
  addEvent({ providerRef, end, ...overrides }: Partial<Omit<WholeSportEvent, 'roundCount'>> & { providerRef?: ProviderEventRef; end?: StartWithPrecision } = {}): WholeSportEvent {
    const event = stamp({
      id: this.id('event'), providerMappings: providerRef === undefined ? [] : [providerMappingOf(providerRef)], sport: 'GOLF', sportUrlSegment: 'golf', name: 'Open', weekName: null,
      slotDefinitions: sportEventSlots(overrides.sport ?? Sport.GOLF), sportLeagueSeasonId: IN_MEMORY_SEASON_ID, sportLeagueId: UNPLACED_SPORT_LEAGUE_ID,
      startDate: new Date('2026-06-04T12:00:00.000Z'), status: 'SCHEDULED',
      autoLifecycleEnabled: true, ...sportPlay(overrides.sport ?? Sport.GOLF),
      // Every sync kind reads the event's provider, as a league whose syncs all read one does (#3288).
      kindSyncProviders: overrides.syncProviderCode === undefined ? [] : Object.values(ProviderSyncKind).map((syncKind) => ({ syncKind, providerCode: overrides.syncProviderCode, syncStart: ProviderSyncStart.SCHEDULED })),
      ...overrides,
      championshipYear: 0,
    });
    event.championshipYear = overrides.championshipYear ?? this.seasonYears.get(event.sportLeagueSeasonId) ?? IN_MEMORY_SEASON_YEAR;
    // Its round count is its Round rows, read with it (#2008), as the adapter's count does.
    const counted = Object.defineProperty(event, 'roundCount', {
      enumerable: true,
      get: () => this.roundRows.filter((round) => round.sportEventId === event.id).length,
    }) as WholeSportEvent;
    // An end given without its precision is a time of day, as every feed but a day-only one states it.
    this.writeEnd(counted, end ?? (overrides.endDate === undefined ? null : { at: overrides.endDate, precision: overrides.endDatePrecision ?? StartPrecision.DATE_TIME }));
    this.events.push(counted);
    return counted;
  }

  /** An event's end with its precision, and when it is over by, as the adapter reads them (#3570). */
  private writeEnd(event: WholeSportEvent, end: StartWithPrecision | null): void {
    if (end === null) {
      delete event.endDate;
      delete event.endDatePrecision;
      delete event.endsBy;
      return;
    }
    const timeZone = this.sportLeagues.find((league) => league.id === event.sportLeagueId)?.timeZone ?? 'UTC';
    event.endDate = end.at;
    event.endDatePrecision = end.precision;
    event.endsBy = sportEventEndsBy({ endDate: end.at, endDatePrecision: end.precision }, timeZone) ?? undefined;
  }

  /** The event's id at the provider with this code, if the provider has one for it. */
  externalIdAt(sportEventId: string, providerId: string): string | undefined {
    return this.events.find((row) => row.id === sportEventId)?.providerMappings
      .find((mapping) => mapping.providerCode === providerId)?.externalId;
  }

  /**
   * An event that covers its one slot (#2044), as every synced event does: tiers and prices live on
   * an event slot, so an event with none has no set to write.
   */
  addSlottedEvent(overrides: Partial<WholeSportEvent> & { providerRef?: ProviderEventRef } = {}): WholeSportEvent {
    const event = this.addEvent(overrides);
    this.eventSlotOf(event.id);
    return event;
  }

  /**
   * The event's one slot (#2006): the slot it was made on, else a slot of its Season the sync keeps,
   * given to it now (an event a test added straight to the store has none), so it stays no test
   * event. Throws for an event of several.
   */
  eventSlotOf(sportEventId: string, overrides: Partial<SportLeagueSeasonSlot> = {}): SportLeagueSeasonSlot {
    const slots = this.slotsByEvent.get(sportEventId) ?? [];
    if (slots.length > 1) throw new Error(`Sport event ${sportEventId} has ${String(slots.length)} slots; name the round's.`);
    if (slots.length === 1) return slots[0];
    const event = this.events.find((row) => row.id === sportEventId);
    if (!event) throw new Error(`unknown sport event ${sportEventId}`);
    const id = this.addTestSlot({ id: event.sportLeagueId, currentSeasonId: event.sportLeagueSeasonId }, event.startDate, { isTestData: false, label: null, ...overrides });
    const slot = this.seasonSlots.find((candidate) => candidate.id === id) as SportLeagueSeasonSlot;
    this.slotsByEvent.set(sportEventId, [slot]);
    return slot;
  }

  /**
   * Gives an event these rounds, through the round repository's one insert: all in its one slot,
   * or each in the slot `seasonSlotIdOf` names for it.
   */
  addRounds(sportEventId: string, rounds: readonly SportEventRoundSchedule[], seasonSlotIdOf?: (roundNumber: number) => string): Promise<void> {
    const seasonSlotOf = seasonSlotIdOf ?? (() => this.eventSlotOf(sportEventId).id);
    return this.roundRepo().createMany(rounds.map((round) => ({ sportEventId, seasonSlotId: seasonSlotOf(round.roundNumber), ...round })));
  }

  /**
   * Gives an event one slot per round, each of the kind given in order (a bracket: its FINAL last),
   * slots the sync keeps unless `isTestData` says otherwise. Answers the slots' ids, for `addRounds`.
   */
  addRoundSlots(sportEventId: string, slots: ReadonlyArray<Partial<SportLeagueSeasonSlot> & { slotKind: SlotKind }>): string[] {
    const event = this.events.find((row) => row.id === sportEventId);
    if (!event) throw new Error(`unknown sport event ${sportEventId}`);
    const added = slots.map((overrides) => {
      const id = this.addTestSlot({ id: event.sportLeagueId, currentSeasonId: event.sportLeagueSeasonId }, event.startDate, { isTestData: false, label: null, ...overrides });
      return this.seasonSlots.find((candidate) => candidate.id === id) as SportLeagueSeasonSlot;
    });
    this.slotsByEvent.set(sportEventId, [...(this.slotsByEvent.get(sportEventId) ?? []), ...added]);
    return added.map((slot) => slot.id);
  }

  /** Gives an event's first slot these tiers (#2044), through the tier repository's one insert. */
  async addTiers(sportEventId: string, tiers: readonly SportEventSlotTierDefinition[]): Promise<void> {
    const slot = this.tierSetSlotOf(sportEventId);
    return this.tierRepo().createMany(tiers.map((tier) => ({ sportEventSlotId: slot.id, ...tier })));
  }

  /** The active tiered or budget templates, with their coverage and the slot definitions each lists, which the tier-set rule reads (#2044). */
  tierSetTemplates: Array<TierSetTemplateListing & { slotDefinitionIds: readonly string[] }> = [];

  /**
   * The event's slots as their tier sets read them (#2044), in play order, those holding a set
   * (`eventSlotSets`) and its tier-set slot marked; none for an event covering no slot.
   */
  tierSlotsOf(sportEventId: string): Array<SportEventTierSlot & SportEventShownTierSlot> {
    const slots = [...(this.slotsByEvent.get(sportEventId) ?? [])].sort((left, right) => compareInPlayOrder(this.playPlaceOf(left), this.playPlaceOf(right))).map((seasonSlot) => ({
      seasonSlot,
      templates: this.tierSetTemplates
        .filter((template) => template.slotDefinitionIds.includes(seasonSlot.slotDefinitionId))
        .map(({ templateId, coverageMode }) => ({ templateId, coverageMode, contestType: ContestType.TIERED })),
      // Built when tiered or priced from a profile (#2226), as the slot's columns record it.
      storesSet: this.slotTierSettings.has(seasonSlot.id) || this.slotPricings.has(seasonSlot.id),
    }));
    // The event's status, which the kept rule reads (#2248).
    const event = this.events.find((row) => row.id === sportEventId);
    if (event === undefined) return [];
    return eventSlotSets(slots, event).map(({ slot: { seasonSlot: slot }, holdsTierSet, isTierSetSlot, holdsPlayerSet }) => {
      const tierSettings = this.slotTierSettings.get(slot.id);
      const tierProfile = tierSettings && this.platformTierProfiles.find((profile) => profile.id === tierSettings.platformTierProfileId);
      const pricing = this.slotPricings.get(slot.id);
      return {
        id: slot.id,
        sportEventId,
        seasonSlotId: slot.id,
        slotDefinitionId: slot.slotDefinitionId,
        seasonSlotStatus: slot.status,
        locksAt: slot.locksAt,
        holdsTierSet,
        isTierSetSlot,
        holdsPlayerSet,
        tierSettings: tierSettings ?? null,
        tierLayout: tierProfile ? slotTierLayoutOf(tierProfile, tierSettings.tierSize, tierSettings.spread) : null,
        pricing: pricing ?? null,
      };
    });
  }

  /**
   * The event's first slot (`tierSlotsOf`). An event a test added straight to the store with no
   * slot is given its one slot now, as `eventSlotOf` does.
   */
  tierSetSlotOf(sportEventId: string): SportEventTierSlot & SportEventShownTierSlot {
    if ((this.slotsByEvent.get(sportEventId) ?? []).length === 0) this.eventSlotOf(sportEventId);
    const first = this.tierSlotsOf(sportEventId).find((slot) => slot.isTierSetSlot);
    if (!first) throw new Error(`Sport event ${sportEventId} has no slot.`);
    return first;
  }

  addToField(sportEventId: string, participantId: string, overrides: Partial<SportEventParticipant> = {}): SportEventParticipant {
    const entry = stamp({ id: this.id('sep'), sportEventId, participantId, status: SportEventParticipantStatus.ACTIVE, metadata: {}, ...overrides });
    this.field.push(entry);
    return entry;
  }

  roundNumberOf(sportEventRoundId: string): number {
    return this.roundRows.find((round) => round.id === sportEventRoundId)?.roundNumber ?? 0;
  }

  // --- Ports ---------------------------------------------------------------------------

  sportRepo(): SportRepository {
    return {
      findById: async (id) => this.sports.find((sport) => sport.id === id) ?? null,
      findBySport: async (sport) => this.sports.find((row) => row.sport === sport) ?? null,
      findAll: async () => [...this.sports],
    };
  }

  sportLeagueRepo(): SportLeagueRepository {
    return {
      ...sportLeagueReadsOf(() => this.sportLeagues),
      findAll: unexercised('SportLeagueRepository.findAll'),
      findLockSettings: unexercised('SportLeagueRepository.findLockSettings'),
      findSyncRows: unexercised('SportLeagueRepository.findSyncRows'),
      findSyncedRows: unexercised('SportLeagueRepository.findSyncedRows'),
      findOverviewRows: unexercised('SportLeagueRepository.findOverviewRows'),
      findPageLeague: unexercised('SportLeagueRepository.findPageLeague'),
      findIdsWithSyncRuns: unexercised('SportLeagueRepository.findIdsWithSyncRuns'),
      findSyncedReading: unexercised('SportLeagueRepository.findSyncedReading'),
      findSyncedEventsProviderLeagueIds: unexercised('SportLeagueRepository.findSyncedEventsProviderLeagueIds'),
      findSyncedProviderLeagueIds: unexercised('SportLeagueRepository.findSyncedProviderLeagueIds'),
      findFeedLeague: unexercised('SportLeagueRepository.findFeedLeague'),
      findDefinitions: unexercised('SportLeagueRepository.findDefinitions'),
      edit: unexercised('SportLeagueRepository.edit'),
      setActive: unexercised('SportLeagueRepository.setActive'),
      lockForDelete: unexercised('SportLeagueRepository.lockForDelete'),
      delete: unexercised('SportLeagueRepository.delete'),
      findRatingSettings: unexercised('SportLeagueRepository.findRatingSettings'),
      findRatedPositions: unexercised('SportLeagueRepository.findRatedPositions'),
      setSyncProviders: unexercised('SportLeagueRepository.setSyncProviders'),
      ensureMapping: unexercised('SportLeagueRepository.ensureMapping'),
      findMappingsSyncing: unexercised('SportLeagueRepository.findMappingsSyncing'),
      findEventsProviderLeagueIds: unexercised('SportLeagueRepository.findEventsProviderLeagueIds'),
      countNamingTierProfiles: unexercised('SportLeagueRepository.countNamingTierProfiles'),
      countNamingPricingProfiles: unexercised('SportLeagueRepository.countNamingPricingProfiles'),
      countNamingScoringProfiles: unexercised('SportLeagueRepository.countNamingScoringProfiles'),
      countNamingRatingProfiles: unexercised('SportLeagueRepository.countNamingRatingProfiles'),
      countNamingLockProfiles: unexercised('SportLeagueRepository.countNamingLockProfiles'),
      findAddresses: unexercised('SportLeagueRepository.findAddresses'),
      findMappingIdsSyncing: unexercised('SportLeagueRepository.findMappingIdsSyncing'),
    };
  }

  participantRepo(): SportLeagueParticipantRepository {
    return {
      findById: unexercised('SportLeagueParticipantRepository.findById'),
      findForLeaguePage: unexercised('SportLeagueParticipantRepository.findForLeaguePage'),
      refreshFedParticipants: unexercised('SportLeagueParticipantRepository.refreshFedParticipants'),
      writeFacts: unexercised('SportLeagueParticipantRepository.writeFacts'),
      addFedParticipants: unexercised('SportLeagueParticipantRepository.addFedParticipants'),
      findByIds: async (ids) => this.participants.filter((row) => ids.includes(row.id)).sort((left, right) => compareText(left.name, right.name)),
      // Best rank first, unranked last by name, as the adapter orders them.
      findBySportLeague: async (sportLeagueId) => this.participants
        .filter((row) => row.sportLeagueId === sportLeagueId)
        .sort((left, right) => (left.ranking ?? Number.POSITIVE_INFINITY) - (right.ranking ?? Number.POSITIVE_INFINITY) || compareText(left.name, right.name)),
      updateRankings: async () => undefined,
      countBySportLeagues: unexercised('SportLeagueParticipantRepository.countBySportLeagues'),
      edit: async () => { throw new Error('not used'); },
      findIdsInLeague: unexercised('SportLeagueParticipantRepository.findIdsInLeague'),
      findNamesInOrder: unexercised('SportLeagueParticipantRepository.findNamesInOrder'),
      lockForDelete: unexercised('SportLeagueParticipantRepository.lockForDelete'),
      delete: unexercised('SportLeagueParticipantRepository.delete'),
      lockForFacts: unexercised('SportLeagueParticipantRepository.lockForFacts'),
    };
  }

  /** The sport league's participants these ids of the provider name (#1853); none without a league. */
  private participantsNamed(sportLeagueId: string | undefined, providerCode: ProviderCode, externalIds: readonly string[]): ParticipantAtProvider[] {
    const inLeague = new Set(this.participants.filter((row) => row.sportLeagueId === sportLeagueId).map((row) => row.id));
    return this.mappings
      .filter((row) => row.providerId === TEST_PROVIDER_ROWS[providerCode].id && externalIds.includes(row.externalId) && inLeague.has(row.participantId))
      .map(({ participantId, externalId }) => ({ participantId, externalId }));
  }

  mappingRepo(): SportLeagueParticipantProviderMappingRepository {
    return {
      findByParticipant: async (participantId) => this.mappings.filter((row) => row.participantId === participantId),
      findFeedIdsInLeague: unexercised('SportLeagueParticipantProviderMappingRepository.findFeedIdsInLeague'),
      findFeedIdOfEach: unexercised('SportLeagueParticipantProviderMappingRepository.findFeedIdOfEach'),
      findFedMappings: unexercised('SportLeagueParticipantProviderMappingRepository.findFedMappings'),
      findShownIdsOfLeague: unexercised('SportLeagueParticipantProviderMappingRepository.findShownIdsOfLeague'),
      findShownIds: unexercised('SportLeagueParticipantProviderMappingRepository.findShownIds'),
      findWithoutIdAtProviders: unexercised('SportLeagueParticipantProviderMappingRepository.findWithoutIdAtProviders'),
      addMissingProviderIds: unexercised('SportLeagueParticipantProviderMappingRepository.addMissingProviderIds'),
      findByExternalIdsOnEvent: async (sportEventId, providerCode, externalIds) =>
        this.participantsNamed(this.events.find((event) => event.id === sportEventId)?.sportLeagueId, providerCode, externalIds),
      findByExternalIdsInLeague: async (sportLeagueId, providerCode, externalIds) => this.participantsNamed(sportLeagueId, providerCode, externalIds),
      findOfKindInLeague: unexercised('SportLeagueParticipantProviderMappingRepository.findOfKindInLeague'),
      findByProviderAndSportLeague: unexercised('SportLeagueParticipantProviderMappingRepository.findByProviderAndSportLeague'),
      findTeamsOfFeedIds: unexercised('SportLeagueParticipantProviderMappingRepository.findTeamsOfFeedIds'),
      hasMapping: unexercised('SportLeagueParticipantProviderMappingRepository.hasMapping'),
      findTeamFeedIds: unexercised('SportLeagueParticipantProviderMappingRepository.findTeamFeedIds'),
      findEveryTeamFeedId: unexercised('SportLeagueParticipantProviderMappingRepository.findEveryTeamFeedId'),
      bind: async (mapping) => {
        const provider = Object.values(TEST_PROVIDER_ROWS).find((candidate) => candidate.id === mapping.providerId);
        if (!provider) return null;
        // One row per provider, feed id, league and type, as the adapter's upsert keeps it: a rebind moves it.
        const existing = this.mappings.find((row) => row.providerId === mapping.providerId && row.externalId === mapping.externalId
          && row.sportLeagueId === mapping.sportLeagueId && row.participantType === mapping.participantType);
        if (existing) return Object.assign(existing, { participantId: mapping.participantId, mappedAt: mapping.mappedAt, updatedAt: new Date() });
        const row = stamp({ id: this.id('mapping'), ...mapping });
        this.mappings.push(row);
        return row;
      },
    };
  }

  sportEventRepo(): SportEventRepository {
    const count = (ids: readonly string[], of: (id: string) => number) => new Map(ids.map((id) => [id, of(id)]));
    return {
      ...sportEventReadsOf(
        () => this.events,
        (sportLeagueId) => this.sportLeagues.find((league) => league.id === sportLeagueId)?.timeZone ?? 'UTC',
        (sportLeagueId) => this.sportLeagues.find((league) => league.id === sportLeagueId)?.name ?? sportLeagueId,
      ),
      findLinks: unexercised('SportEventRepository.findLinks'),
      findIdsOfSportLeague: unexercised('SportEventRepository.findIdsOfSportLeague'),
      findIdsNamedByEventsProvider: unexercised('SportEventRepository.findIdsNamedByEventsProvider'),
      findReadBy: unexercised('SportEventRepository.findReadBy'),
      addMissingProviderIds: unexercised('SportEventRepository.addMissingProviderIds'),
      findSlotsNotOver: unexercised('SportEventRepository.findSlotsNotOver'),
      findLiveScoreTarget: unexercised('SportEventRepository.findLiveScoreTarget'),
      findFieldSyncTarget: unexercised('SportEventRepository.findFieldSyncTarget'),
      findIdsAtProviderId: async (providerCode, sportLeagueId, externalId) => this.events
        .filter((row) => row.sportLeagueId === sportLeagueId && this.externalIdAt(row.id, providerCode) === externalId)
        .sort((left, right) => left.startDate.getTime() - right.startDate.getTime() || left.id.localeCompare(right.id))
        .map((row) => ({ id: row.id, status: row.status })),
      deleteProviderRefs: async (providerCode, sportEventIds) => {
        this.events = this.events.map((row) => (!sportEventIds.includes(row.id) ? row
          : { ...row, providerMappings: row.providerMappings.filter((mapping) => mapping.providerCode !== providerCode) }));
      },
      // No event here is read by its slots' codes: the feed scope is the repository's, tested on Postgres.
      findFeedScope: async (sportEventId) => this.feedScopes.get(sportEventId) ?? null,
      findCoveredAtProvider: async ({ sportLeagueSeasonId }) => this.coveredAtProvider.get(sportLeagueSeasonId) ?? [],
      findFieldFeedIds: async (providerCode, sportLeagueId, ids) => {
        const provider = TEST_PROVIDER_ROWS[providerCode].id;
        const fields = new Map<string, Set<string>>();
        for (const row of this.field.filter((entry) => ids.includes(entry.sportEventId) && entry.status === SportEventParticipantStatus.ACTIVE)) {
          const field = fields.get(row.sportEventId) ?? new Set<string>();
          for (const mapping of this.mappings) {
            if (mapping.participantId === row.participantId && mapping.providerId === provider && mapping.sportLeagueId === sportLeagueId) field.add(mapping.externalId);
          }
          fields.set(row.sportEventId, field);
        }
        return fields;
      },
      findPlayerSetDue: unexercised('SportEventRepository.findPlayerSetDue'),
      // No event here has Season slot starts: the due read is the repository's, tested on Postgres.
      findDraftsWithSlotStartingWithin: async () => [],
      findPreviousEditionIds: async (id) => previousEditionIdsAmong(this.events, id),
      createMany: async (inputs: readonly SportEventCreate[], written: { ids: readonly string[] }) => {
        // A Season slot belongs to at most one event: its unique key, raised the same way.
        const taken = new Set([...this.slotsByEvent.values()].flat().map((slot) => slot.id));
        for (const slotId of inputs.flatMap((input) => input.seasonSlotIds ?? [])) {
          if (taken.has(slotId)) {
            throw Object.assign(new Error('Unique constraint failed'), {
              code: 'P2002',
              meta: { target: ['sport_league_season_id', 'sport_league_season_competition_slot_id'] },
            });
          }
          taken.add(slotId);
        }
        return inputs.map(({ seasonSlotIds, ...input }, index) => {
          const event = this.addEvent({ ...input, status: SPORT_EVENT_INITIAL_STATUS, id: written.ids[index] });
          const slots = this.seasonSlots.filter((slot) => seasonSlotIds?.includes(slot.id));
          if (slots.length > 0) this.slotsByEvent.set(event.id, slots);
          // A week event stores no name (#2314): read back by its league and week, as the adapter's read does.
          if (event.name === null) {
            const league = this.sportLeagues.find((candidate) => candidate.id === event.sportLeagueId);
            Object.assign(event, eventNameOf(event, league === undefined ? null : { leagueName: league.name, slots }));
          }
          return event;
        });
      },
      edit: async (id, updates: SportEventEdit, options) => {
        const row = this.events.find((candidate) => candidate.id === id) as WholeSportEvent;
        const { end, ...rest } = updates;
        for (const [key, value] of Object.entries(rest) as Array<[string, unknown]>) {
          if (value !== undefined) Reflect.set(row, key, nullable(value));
        }
        if (end !== undefined) this.writeEnd(row, end);
        this.backgroundJobs.push(...(options?.jobs ?? []));
      },
      // Guarded by the move's `from`, as the adapter is.
      moveStatus: async (ids, move) => {
        const moved = this.events.filter((row) => ids.includes(row.id) && (move.from as readonly string[]).includes(row.status));
        for (const row of moved) {
          row.status = move.to;
          this.resultsVersions.set(row.id, (this.resultsVersions.get(row.id) ?? 0) + 1);
          if (move.endDate) this.writeEnd(row, { at: move.endDate, precision: StartPrecision.DATE_TIME });
          if (move.release) {
            if (move.release.autoReleaseCheck === null) this.autoReleaseChecks.delete(row.id);
            else this.autoReleaseChecks.set(row.id, move.release.autoReleaseCheck);
          }
        }
        if (moved.length > 0) this.backgroundJobs.push(...(move.jobs ?? []));
        return moved.map((row) => row.id);
      },
      lockForWrite: UNCONTENDED_EVENT_ROWS.eventRows.lockForWrite,
      delete: async (id, jobs) => {
        this.backgroundJobs.push(...jobs);
        const entryIds = new Set(this.field.filter((row) => row.sportEventId === id).map((row) => row.id));
        this.field = this.field.filter((row) => row.sportEventId !== id);
        const slotIds = new Set((this.slotsByEvent.get(id) ?? []).map((slot) => slot.id));
        this.valuationRows = this.valuationRows.filter((row) => !entryIds.has(row.sportEventParticipantId));
        this.roundRows = this.roundRows.filter((row) => row.sportEventId !== id);
        this.tierRows = this.tierRows.filter((row) => !slotIds.has(row.sportEventSlotId));
        this.events = this.events.filter((row) => row.id !== id);
      },
      countParticipants: async (ids) => count(ids, (id) => this.field.filter((row) => row.sportEventId === id).length),
      countUntieredActiveParticipants: async (slot: ValuedSlot) => this.field.filter((row) => (
        row.sportEventId === slot.sportEventId
        && row.status === SportEventParticipantStatus.ACTIVE
        && !this.valuationRows.some((valuation) => valuation.sportEventSlotId === slot.id && valuation.sportEventParticipantId === row.id && (valuation.sportEventSlotTierId || valuation.tierAssignedSource))
      )).length,
      countUnpricedActiveParticipants: async (slot: ValuedSlot) => this.field.filter((row) => (
        row.sportEventId === slot.sportEventId
        && row.status === SportEventParticipantStatus.ACTIVE
        && !this.valuationRows.some((valuation) => valuation.sportEventSlotId === slot.id && valuation.sportEventParticipantId === row.id && valuation.price !== null)
      )).length,
      // The fake keeps team (FIELD) sets only, as its tier reads do.
      countTiers: async (ids, setKinds) => new Map(setKinds.map((setKind) => [setKind, count(ids, (id) => (setKind === TierSetKind.FIELD ? this.tierRows.filter((row) => row.sportEventSlotId === id).length : 0))] as const)),
      findEmptyTierNumbers: async (id) => this.tierRows
        .filter((tier) => tier.sportEventSlotId === id && !this.valuationRows.some((valuation) => (
          valuation.sportEventSlotTierId === tier.id
          && this.field.some((row) => row.id === valuation.sportEventParticipantId && row.status === SportEventParticipantStatus.ACTIVE)
        )))
        .sort((left, right) => left.tierNumber - right.tierNumber)
        .map((tier) => tier.tierNumber),
      // As the adapter: in the one play order, each slot placed in its phase's one competition.
      findSlots: async (ids) => new Map(ids.map((id) => [id, [...(this.slotsByEvent.get(id) ?? [])].sort((left, right) => compareInPlayOrder(this.playPlaceOf(left), this.playPlaceOf(right)))])),
      findSlotStartTiming: async (id) => {
        const event = this.events.find((row) => row.id === id);
        if (event === undefined) return null;
        const league = this.sportLeagues.find((candidate) => candidate.id === event.sportLeagueId);
        const slots = (this.slotsByEvent.get(id) ?? []).map(({ status, startsAt, startsAtPrecision, isTestData }) => ({ status, startsAt, startsAtPrecision, isTestData }));
        // An event a test places in no stored league reads the zone every league the store adds has.
        return { timeZone: league?.timeZone ?? 'UTC', slots, kindSyncProviders: event.kindSyncProviders };
      },
      findHandEntryState: async (id) => this.handEntryStateOf(id),
      markResultsChanged: async (ids, jobs) => {
        for (const id of ids) if (this.events.some((event) => event.id === id)) this.resultsVersions.set(id, (this.resultsVersions.get(id) ?? 0) + 1);
        this.backgroundJobs.push(...jobs);
      },
      markScheduleChanged: async (ids) => {
        for (const id of new Set(ids)) if (this.events.some((event) => event.id === id)) this.scheduleVersions.set(id, (this.scheduleVersions.get(id) ?? 0) + 1);
      },
      findIdsPlayingIn: unexercised('SportEventRepository.findIdsPlayingIn'),
      findIdsFielding: async (participantIds) => [...new Set(this.field.filter((row) => participantIds.includes(row.participantId)).map((row) => row.sportEventId))].sort(),
      markFieldChanged: async (ids) => {
        for (const id of new Set(ids)) if (this.events.some((event) => event.id === id)) this.fieldVersions.set(id, (this.fieldVersions.get(id) ?? 0) + 1);
      },
      // The store keeps no competitions: an event is one a ONE_EVENT competition with no proper name
      // makes, so the feed sets a synced event's name, and a test event's is its admin's.
      findNameShape: async (id) => {
        const handEntry = this.handEntryStateOf(id);
        return handEntry === null ? null : { handEntry, eventGrouping: EventGrouping.ONE_EVENT, competitionName: null };
      },
      writeFacts: async ({ sportEventId, values, jobs }) => {
        const event = this.events.find((row) => row.id === sportEventId);
        if (event === undefined) throw new Error(`No sport event ${sportEventId}.`);
        // The changed facts' follow-ups are written with them, as the adapter writes them (#3884).
        this.backgroundJobs.push(...jobs);
        if (values.name !== undefined) event.name = values.name;
        if (values.venue !== undefined) event.venue = values.venue ?? undefined;
        if (values.location !== undefined) event.location = values.location ?? undefined;
      },
      countBySportLeagues: unexercised('SportEventRepository.countBySportLeagues'),
      findHeldDrafts: unexercised('SportEventRepository.findHeldDrafts'),
      // A provider's events are those it syncs (#2338), as the adapter reads them: the events of an
      // active league whose selected mapping names the provider, but a test event.
      summarizeByProviders: unexercised('SportEventRepository.summarizeByProviders'),
      // An event's own notification finds it by the provider's id for it; a game's finds its Games'
      // events the provider syncs, whether or not they have an id of their own (#2338).
      findNotifiedEventsByProviderId: unexercised('SportEventRepository.findNotifiedEventsByProviderId'),
      findNotifiedEventsOfGames: unexercised('SportEventRepository.findNotifiedEventsOfGames'),
      // An event is a candidate by its next slot to start (#2049), as the adapter narrows it.
      findAutoReleaseCandidates: async (now, horizon) => [...this.events].sort((left, right) => compareText(left.id, right.id)).flatMap((row) => {
        const league = this.sportLeagues.find((candidate) => candidate.id === row.sportLeagueId);
        const slots = this.slotsByEvent.get(row.id) ?? [];
        const nextSlotStart = league === undefined ? null : nextSlotToStart(slots, row, league.timeZone, now);
        if (row.status !== 'DRAFT' || nextSlotStart === null || nextSlotStart > horizon) return [];
        const eventsMapping = league === undefined ? null : syncProviderOf(league, ProviderSyncKind.EVENTS);
        if (!league?.isActive || eventsMapping === null || league.autoReleaseDaysBeforeStart === null) return [];
        // A test event is released by hand only (#2004).
        if (slots.some((slot) => slot.isTestData)) return [];
        return [{
          id: row.id, nextSlotStart,
          syncProviderCode: eventsMapping.providerCode, autoReleaseDaysBeforeStart: league.autoReleaseDaysBeforeStart,
        }];
      }),
      recordAutoReleaseCheck: async (sportEventId, check) => {
        if (check === null) this.autoReleaseChecks.delete(sportEventId);
        else this.autoReleaseChecks.set(sportEventId, check);
      },
      findAutoReleaseCheck: async (sportEventId) => this.autoReleaseChecks.get(sportEventId) ?? null,
      // Scripted: which events are at a contest's cutoff is the adapter's query, tested on Postgres.
      findIdsWithContestsAtCutoff: async () => [...this.coveredAtCutoff],
    };
  }

  roundRepo(): SportEventRoundRepository {
    return {
      findBySportEvent: async (sportEventId) => this.roundRows
        .filter((row) => row.sportEventId === sportEventId)
        .sort((left, right) => left.roundNumber - right.roundNumber),
      findByNumber: async (sportEventId, roundNumber) => this.roundRows.find((row) => row.sportEventId === sportEventId && row.roundNumber === roundNumber) ?? null,
      findIdByNumber: async (sportEventId, roundNumber) => this.roundRows.find((row) => row.sportEventId === sportEventId && row.roundNumber === roundNumber)?.id ?? null,
      findBySportEvents: async (sportEventIds) => this.roundRows
        .filter((row) => sportEventIds.includes(row.sportEventId))
        .sort((left, right) => left.sportEventId.localeCompare(right.sportEventId) || left.roundNumber - right.roundNumber),
      createMany: async (rounds) => {
        for (const round of rounds) {
          // A round is played in one of its own event's slots: the composite key, raised as a throw.
          const slot = (this.slotsByEvent.get(round.sportEventId) ?? []).find((candidate) => candidate.id === round.seasonSlotId)
            // A test that takes an event's slots away keeps its rounds' slot playable.
            ?? (this.roundRows.some((row) => row.sportEventId === round.sportEventId && row.slot.seasonSlotId === round.seasonSlotId)
              ? this.seasonSlots.find((candidate) => candidate.id === round.seasonSlotId)
              : undefined);
          if (!slot) throw new Error(`Season slot ${round.seasonSlotId} is not one of sport event ${round.sportEventId}'s slots.`);
          this.roundRows.push(stamp({ id: this.id('round'), sportEventId: round.sportEventId, roundNumber: round.roundNumber, scheduledDate: round.scheduledDate, scheduledEndAt: round.scheduledEndAt ?? null, slot: roundSlotOf(slot, this.slotPeriods.get(slot.id) ?? null, this.neutralSiteSlots.has(slot.id)) }));
        }
      },
      reschedule: async (sportEventId, rounds) => {
        if (rounds.some((round) => !this.roundRows.some((row) => row.sportEventId === sportEventId && row.roundNumber === round.roundNumber))) {
          throw new Error('unknown round');
        }
        for (const round of rounds) {
          const row = this.roundRows.find((candidate) => candidate.sportEventId === sportEventId && candidate.roundNumber === round.roundNumber) as SportEventRound;
          row.scheduledDate = round.scheduledDate;
          if (round.scheduledEndAt !== undefined) row.scheduledEndAt = round.scheduledEndAt;
        }
      },
      // The in-memory store keeps no match or participant-round rows: every round reads as scheduled.
      findResultFacts: async () => new Map(),
      countCalledOffRounds: async (sportEventIds) => {
        const counts = new Map<string, number>();
        for (const round of this.roundRows.filter((row) => sportEventIds.includes(row.sportEventId))) {
          // The store keeps a FIELD round's Match status apart from its head-to-head matches.
          const fieldStatus = this.fieldMatchStatusByRound.get(round.id);
          const statuses = [
            ...this.matchRows.filter((match) => match.sportEventId === round.sportEventId && match.roundNumber === round.roundNumber).map(({ status }) => status),
            ...(fieldStatus === undefined ? [] : [fieldStatus]),
          ];
          if (isRoundOfMatchesCalledOff(statuses)) counts.set(round.sportEventId, (counts.get(round.sportEventId) ?? 0) + 1);
        }
        return counts;
      },
    };
  }

  fieldRepo(): SportEventParticipantRepository {
    const apply = (row: SportEventParticipant, patch: SportEventParticipantPatch) => {
      for (const [key, value] of Object.entries(patch)) {
        if (value !== undefined) Reflect.set(row, key, nullable(value));
      }
    };
    const setPrice = (slot: ValuedSlot, id: string, price: number | null) => {
      const valuation = this.valuationIn(slot, id);
      // A hand price leaves the calculation's basis as it was: the admin override says who set it (#3287).
      valuation.price = price;
    };
    const setTier = (slot: ValuedSlot, id: string, tier: { sportEventSlotTierId: string; tierOrderIndex: number }) => {
      Object.assign(this.valuationIn(slot, id), tier);
    };
    // The field order, as the adapter reads it: by seed, rows with none last, then the participant's name.
    const nameOf = (participantId: string) => this.participants.find((row) => row.id === participantId)?.name ?? '';
    const bySeed = (sportEventId: string) => this.field
      .filter((row) => row.sportEventId === sportEventId)
      .sort((left, right) => (left.seedNumber ?? Infinity) - (right.seedNumber ?? Infinity) || compareText(nameOf(left.participantId), nameOf(right.participantId)));
    return {
      findById: async (id) => this.field.find((row) => row.id === id) ?? null,
      countByParticipant: unexercised('SportEventParticipantRepository.countByParticipant'),
      findSportEventIdOf: unexercised('SportEventParticipantRepository.findSportEventIdOf'),
      findPickedRows: unexercised('SportEventParticipantRepository.findPickedRows'),
      findHighestStartedRound: unexercised('SportEventParticipantRepository.findHighestStartedRound'),
      findCheapestOpenRows: unexercised('SportEventParticipantRepository.findCheapestOpenRows'),
      findDrawRows: unexercised('SportEventParticipantRepository.findDrawRows'),
      findByIds: unexercised('SportEventParticipantRepository.findByIds'),
      findRowLinks: unexercised('SportEventParticipantRepository.findRowLinks'),
      writePlayerRows: unexercised('SportEventParticipantRepository.writePlayerRows'),
      findTeamRows: async (sportEventId) => bySeed(sportEventId).map(({ id, participantId, status, ranking, oddsToWin, seedNumber }) => ({ id, participantId, status, ranking: ranking ?? null, oddsToWin: oddsToWin ?? null, seedNumber: seedNumber ?? null })),
      findTeamRowsWithFeedIds: unexercised('SportEventParticipantRepository.findTeamRowsWithFeedIds'),
      findRowsOfParticipants: unexercised('SportEventParticipantRepository.findRowsOfParticipants'),
      writeFedField: unexercised('SportEventParticipantRepository.writeFedField'),
      findBySportEvent: async (sportEventId) => bySeed(sportEventId),
      // The store holds team and golfer rows only, never a player row (#2025).
      findOnField: async (sportEventId, sportEventParticipantId) => bySeed(sportEventId).find((row) => row.id === sportEventParticipantId) ?? null,
      findFieldRowStatus: async (sportEventId, sportEventParticipantId) => bySeed(sportEventId).find((row) => row.id === sportEventParticipantId)?.status ?? null,
      findPlayersBySportEvent: async () => [],
      findPlayersBySportEvents: async () => [],
      findPlayerFieldForEvent: async () => [],
      findBySportEvents: async (sportEventIds) => [...new Set(sportEventIds)].sort(compareText).flatMap((sportEventId) => bySeed(sportEventId)),
      hasField: async (sportEventId) => this.field.some((row) => row.sportEventId === sportEventId),
      isSeated: async (sportEventId) => this.emptySeatCounts.has(sportEventId),
      findSeatedTeams: async (sportEventId) => this.seatedTeamsOf(sportEventId),
      findScoringPlayers: async () => [],
      findFieldForEvent: async ({ sportEventId, sportLeagueId }) => bySeed(sportEventId).map((entry) => this.fieldRow(entry, sportLeagueId)),
      findSlotField: async ({ sportEventId, sportLeagueId }, seasonSlotId) => bySeed(sportEventId).map((entry) => this.fieldRow(entry, sportLeagueId, seasonSlotId)),
      findScoringFields: async (events) => events.flatMap(({ sportEventId }) => bySeed(sportEventId).map((row): ScoringFieldRow => {
        const { entry: { id, participantId, status, seedNumber }, participant, standing, fieldResults, holdsSeat } = this.fieldRow(row, '');
        return {
          entry: { id, sportEventId, participantId, status, seedNumber },
          participant: { id: participant.id, name: participant.name },
          standing: standing && { position: standing.position, status: standing.status, scoreToPar: standing.scoreToPar, asOf: standing.asOf },
          fieldResults,
          holdsSeat,
        };
      })),
      findRoundProgress: async ({ sportEventId }) => bySeed(sportEventId).map((row) => {
        const { entry: { id, status }, standing, fieldResults } = this.fieldRow(row, '');
        return { entry: { id, status }, standing: standing && { status: standing.status }, fieldResults };
      }),
      findBracketTeams: async (sportEventIds) => [...new Set(sportEventIds)].sort(compareText).flatMap((sportEventId) => bySeed(sportEventId)
        .map(({ id, participantId, status, seedNumber }) => ({ id, sportEventId, participantId, status, seedNumber, name: nameOf(participantId) }))),
      findFieldTeams: async (sportEventId) => {
        if (!this.events.some((event) => event.id === sportEventId)) return null;
        return bySeed(sportEventId)
          .map((row) => {
            const { entry: { id }, participant } = this.fieldRow(row, '');
            return { id, participant: { id: participant.id, name: participant.name, shortName: participant.shortName } };
          })
          .sort((left, right) => compareText(left.participant.name, right.participant.name));
      },
      findFieldsForEvents: async (events) => events.flatMap(({ sportEventId, sportLeagueId }) => bySeed(sportEventId).map((entry) => this.fieldRow(entry, sportLeagueId))),
      findFieldRow: async ({ sportEventId, sportLeagueId }, sportEventParticipantId) => {
        const entry = this.field.find((row) => row.id === sportEventParticipantId && row.sportEventId === sportEventId);
        return entry ? this.fieldRow(entry, sportLeagueId) : null;
      },
      countDistinctParticipants: unexercised('SportEventParticipantRepository.countDistinctParticipants'),
      findPickSheetRows: unexercised('SportEventParticipantRepository.findPickSheetRows'),
      createMany: async (sportEventId, rows: readonly SportEventParticipantCreate[], jobs) => {
        this.backgroundJobs.push(...(jobs ?? []));
        for (const { participantId } of rows) this.addToField(sportEventId, participantId);
      },
      updateMany: async ({ entries }, jobs) => {
        this.backgroundJobs.push(...(jobs ?? []));
        if (entries.some((entry) => !this.field.some((row) => row.id === entry.id))) {
          throw new Error('unknown field row');
        }
        for (const entry of entries) {
          apply(this.field.find((row) => row.id === entry.id) as SportEventParticipant, entry.updates);
          const { valuation } = entry;
          if (valuation?.price !== undefined) setPrice(valuation.slot, entry.id, valuation.price);
          if (valuation?.tier !== undefined) setTier(valuation.slot, entry.id, valuation.tier);
        }
      },
      delete: async (id, jobs) => {
        this.backgroundJobs.push(...(jobs ?? []));
        this.field = this.field.filter((row) => row.id !== id);
        this.valuationRows = this.valuationRows.filter((row) => row.sportEventParticipantId !== id);
      },
      deleteMany: async (ids, jobs) => {
        this.backgroundJobs.push(...(jobs ?? []));
        this.field = this.field.filter((row) => !ids.includes(row.id));
        this.valuationRows = this.valuationRows.filter((row) => !ids.includes(row.sportEventParticipantId));
      },
    };
  }

  /** The contests on the store's events, and the picks of its field rows, as the contests owner answers them (`SportEventContestReader`). */
  eventContests(): Pick<SportEventContestReader, 'countAllOnEvent' | 'countPicksOfRow' | 'findPickedRowIds'> {
    return {
      countAllOnEvent: async (id) => this.contestsByEvent.get(id) ?? 0,
      countPicksOfRow: async (id) => this.picksByEntry.get(id) ?? 0,
      findPickedRowIds: async (ids) => ids.filter((id) => (this.picksByEntry.get(id) ?? 0) > 0),
    };
  }

  /** The Season slots an event's Games are placed in (`EventSeasonReader`), from the placements a test sets. */
  eventSeasons(): Pick<EventSeasonReader, 'findPlacedGames'> {
    return { findPlacedGames: async (sportEventId) => this.placedGames.get(sportEventId) ?? [] };
  }

  /** What an event's release asks about it (`EventReleaseFactsReader`), from the counts a test sets. */
  releaseFacts(): Pick<EventReleaseFactsReads, 'read'> {
    return {
      read: async (event) => ({
        contestSetupCount: this.contestSetupCounts.get(event.sportLeagueId) ?? 1,
        rosterSetupCount: this.rosterSetupCounts.get(event.id) ?? 1,
        emptySeatCount: this.emptySeatCounts.get(event.id) ?? null,
        unnamedSeedGroups: [],
        formatScored: event.format === null ? null : (this.scoredFormatsByLeague.get(event.sportLeagueId) ?? []).includes(event.format),
      }),
    };
  }

  /** Which of an event's slots hold a set (`EventSetSlotReader`), from the templates the store lists. */
  setSlots(): EventSetSlotReads {
    return {
      findTierSlots: async (sportEventIds) => new Map(sportEventIds.map((id) => [id, this.events.some((event) => event.id === id) ? this.tierSlotsOf(id).map(({ tierLayout: _tierLayout, ...slot }) => slot) : []])),
      findShownTierSlots: async (slotsByEvent) => new Map([...slotsByEvent.keys()].map((id) => [id, this.tierSlotsOf(id).map(({ tierSettings: _tierSettings, ...slot }) => slot)])),
      findReleaseTierSlots: async (sportEventId) => this.tierSlotsOf(sportEventId).map(({ tierLayout: _tierLayout, ...slot }) => slot),
      findContestSetSlots: async (sportEventIds, choice) => new Map(sportEventIds.flatMap((sportEventId) => {
        const slot = this.contestSetSlotOf({ sportEventId, ...choice });
        return slot === undefined ? [] : [[sportEventId, slot] as const];
      })),
      findSetSlotOfEach: async (asks) => asks.map((ask) => this.contestSetSlotOf(ask)),
    };
  }

  /** The slot whose set a contest picks from, by the rule the reader asks (`contestTierSetSlot`, `contestPlayerSetSlot`). */
  private contestSetSlotOf({ sportEventId, setKind, coveredSlotDefinitionIds }: ContestSetAsk): ContestSetSlot | undefined {
    const slots = this.events.some((event) => event.id === sportEventId) ? this.tierSlotsOf(sportEventId) : [];
    const slot = setKind === TierSetKind.PLAYER ? contestPlayerSetSlot(slots, coveredSlotDefinitionIds) : contestTierSetSlot(slots, coveredSlotDefinitionIds);
    return slot === undefined ? undefined : { id: slot.id, sportEventId, seasonSlotId: slot.seasonSlotId, pricing: slot.pricing };
  }

  /** The store models no Season teams. */
  seasonTeams(): Pick<BracketSeatRepository, 'findSeasonTeamParticipantIds'> {
    return { findSeasonTeamParticipantIds: unexercised('BracketSeatRepository.findSeasonTeamParticipantIds') };
  }

  tierRepo(): SportEventSlotTierRepository {
    // Slot by slot in the order asked, each by tier number, as the adapter's read answers them.
    const findBySlots = async (slotIds: readonly string[]) => [...new Set(slotIds)].flatMap((slotId) => this.tierRows
      .filter((row) => row.sportEventSlotId === slotId)
      .sort((left, right) => left.tierNumber - right.tierNumber));
    return {
      findSetSlots: async (sportEventIds) => new Map(sportEventIds.map((id) => [id, (this.slotsByEvent.get(id) ?? []).map((slot) => ({
        id: slot.id,
        sportEventId: id,
        seasonSlotId: slot.id,
        eventStatus: expectDefined(this.events.find((event) => event.id === id), 'the slot\'s event').status,
        tierSettings: this.slotTierSettings.get(slot.id) ?? null,
        pricing: this.slotPricings.get(slot.id) ?? null,
      }))])),
      findSlotId: async (sportEventId, seasonSlotId) => (this.events.some((event) => event.id === sportEventId) ? this.tierSlotsOf(sportEventId) : [])
        .find((slot) => slot.seasonSlotId === seasonSlotId)?.id ?? null,
      findBySlot: async (slotId) => findBySlots([slotId]),
      findByKeys: async (slotId, _setKind, tierKeys) => (await findBySlots([slotId])).filter((tier) => tierKeys.includes(tier.tierKey)),
      findBySlots,
      createMany: async (tiers) => {
        for (const tier of tiers) this.tierRows.push(stamp({ id: this.id('tier'), ...tier }));
      },
      replace: async (sportEventSlotId, tiers) => {
        const existing = this.tierRows.filter((row) => row.sportEventSlotId === sportEventSlotId);
        const keep = new Set(tiers.map((tier) => tier.tierKey));
        for (const tier of tiers) {
          const row = existing.find((candidate) => candidate.tierKey === tier.tierKey);
          if (row) Object.assign(row, tier);
          else this.tierRows.push(stamp({ id: this.id('tier'), sportEventSlotId, ...tier }));
        }
        const removed = new Set(existing.filter((row) => !keep.has(row.tierKey)).map((row) => row.id));
        // A removed tier's rows lose their place; the replace then places the field again (#3287).
        for (const valuation of this.valuationRows) {
          if (valuation.sportEventSlotTierId && removed.has(valuation.sportEventSlotTierId)) {
            valuation.sportEventSlotTierId = null;
            valuation.tierOrderIndex = null;
            valuation.tierAssignedSource = null;
          }
        }
        this.tierRows = this.tierRows.filter((row) => !removed.has(row.id));
      },
      // The fake keeps team (FIELD) sets only.
      countSlotsNamingTierProfile: unexercised('SportEventSlotTierRepository.countSlotsNamingTierProfile'),
      countValuations: async (sportEventSlotIds, setKinds) => this.tierRows
        .filter((row) => setKinds.includes(TierSetKind.FIELD) && sportEventSlotIds.includes(row.sportEventSlotId))
        .map((tier) => ({ sportEventSlotId: tier.sportEventSlotId, setKind: TierSetKind.FIELD, sportEventSlotTierId: tier.id, count: this.valuationRows.filter((valuation) => valuation.sportEventSlotTierId === tier.id && this.field.some((row) => row.id === valuation.sportEventParticipantId && isInField(row))).length }))
        .filter(({ count }) => count > 0),
    };
  }

  /** A field row's valuation in the slot's set, made empty when it has none. */
  private valuationIn(slot: ValuedSlot, sportEventParticipantId: string): SportEventSlotParticipantValuation {
    let row = this.valuationRows.find((candidate) => candidate.sportEventSlotId === slot.id && candidate.sportEventParticipantId === sportEventParticipantId);
    if (!row) {
      row = stamp({ id: this.id('valuation'), sportEventSlotId: slot.id, sportEventParticipantId, sportEventSlotTierId: null, tierOrderIndex: null, tierAssignedSource: null, price: null, priceAssignedSource: null });
      this.valuationRows.push(row);
    }
    return row;
  }

  /** The tier profile each sport league names, by league id: what the tier service reads. */
  platformTierProfileRepo(): Pick<PlatformTierProfileRepository, 'findBySportLeague' | 'findById'> {
    return {
      findBySportLeague: async (sportLeagueId) => this.profileOf(this.platformTierProfiles, sportLeagueId, 'platformTierProfileId'),
      findById: async (id) => {
        const profile = this.platformTierProfiles.find((row) => row.id === id);
        return profile ? { ...profile } : null;
      },
    };
  }

  /** The pricing profile each sport league names, by league id. */
  platformPricingProfileRepo(): Pick<PlatformPricingProfileRepository, 'findBySportLeague' | 'exists'> {
    return {
      findBySportLeague: async (sportLeagueId) => this.profileOf(this.platformPricingProfiles, sportLeagueId, 'platformPricingProfileId'),
      exists: async (id) => this.platformPricingProfiles.some((row) => row.id === id),
    };
  }

  /** The players' stored ratings (#2028), by participant: what a RATING field order reads. A test sets them. */
  readonly playerRatings = new Map<string, number>();

  ratingRepo(): FieldRatingsReads {
    return {
      findFieldRatings: async (_sportEventId, participantIds) => new Map(participantIds.flatMap((id) => {
        const rating = this.playerRatings.get(id);
        return rating === undefined ? [] : [[id, rating] as const];
      })),
    };
  }

  /** The placeholder league an event is on by default names the default profiles. */
  private profileOf<T extends { id: string }>(profiles: T[], sportLeagueId: string, key: 'platformTierProfileId' | 'platformPricingProfileId'): T | null {
    const league = this.sportLeagues.find((row) => row.id === sportLeagueId);
    // Any other league does not exist, and names none, as the adapter answers.
    if (!league && sportLeagueId !== UNPLACED_SPORT_LEAGUE_ID) return null;
    const profileId = league ? league[key] : { platformTierProfileId: IN_MEMORY_PLATFORM_TIER_PROFILE_ID, platformPricingProfileId: IN_MEMORY_PLATFORM_PRICING_PROFILE_ID }[key];
    const profile = profiles.find((row) => row.id === profileId);
    return profile ? { ...profile } : null;
  }

  /** A sport league of its own naming a new tier profile of this layout (#1844), for events to sit in. */
  addLeagueWithPlatformTierProfile(
    layout: Pick<EqualGroupsLayout, 'tierCount' | 'tierSize'> & Partial<Pick<EqualGroupsLayout, 'lastTier' | 'lastTierMax'>>,
    sources: readonly FieldOrderBasis[] = ODDS_FIRST,
  ): WholeSportLeague {
    const profile: PlatformTierProfile = stamp({ id: this.id('tier-profile'), code: `TIERS_${layout.tierCount}_OF_${layout.tierSize}`, name: `${layout.tierCount} tiers of ${layout.tierSize}`, description: 'A tier profile for this test.', sources: [...sources], type: TierProfileType.EQUAL_GROUPS, lastTier: 'ALL_REMAINING' as const, lastTierMax: null, ...layout });
    this.platformTierProfiles.push(profile);
    return Object.assign(this.addSportLeague('sport-1', `League ${profile.id}`), { platformTierProfileId: profile.id });
  }

  /**
   * A sport league of its own naming a new RANGES tier profile (#2160) and a pricing profile with
   * Standard's values and the same sources, so the league's two profiles start with one source.
   */
  addLeagueWithRangesTierProfile(ranges: TierRange[], sources: readonly FieldOrderBasis[]): WholeSportLeague {
    const profile: PlatformTierProfile = stamp({ id: this.id('tier-profile'), code: `RANGES_${ranges.length}`, name: `${ranges.length} ranges`, description: 'A tier profile for this test.', sources: [...sources], type: TierProfileType.RANGES, ranges });
    this.platformTierProfiles.push(profile);
    const pricingId = this.id('pricing-profile');
    this.platformPricingProfiles.push(stamp({ id: pricingId, code: pricingId.toUpperCase().replaceAll('-', '_'), name: `Standard by ${sources[0]}`, description: 'A pricing profile for this test.', sources: [...sources], salaryCap: 50_000, unit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 4 }));
    return Object.assign(this.addSportLeague('sport-1', `League ${profile.id}`), { platformTierProfileId: profile.id, platformPricingProfileId: pricingId });
  }

  /** A sport league of its own naming a new pricing profile with these values (#1844). */
  addLeagueWithPlatformPricingProfile(values: BudgetPricingProfile, sources: readonly FieldOrderBasis[] = ODDS_FIRST): WholeSportLeague {
    const id = this.id('pricing-profile');
    const profile: PlatformPricingProfile = stamp({ id, code: id.toUpperCase().replaceAll('-', '_'), description: 'A pricing profile for this test.', sources: [...sources], ...values });
    this.platformPricingProfiles.push(profile);
    return Object.assign(this.addSportLeague('sport-1', `League ${profile.id}`), { platformPricingProfileId: profile.id });
  }

  valuationRepo(): SportEventSlotParticipantValuationRepository {
    // By tier number then place in the tier, a row in no tier last, as the adapter orders them.
    const tierNumberOf = (tierId: string | null) => this.tierRows.find((tier) => tier.id === tierId)?.tierNumber ?? Infinity;
    const byTierPlace = (left: SportEventSlotParticipantValuation, right: SportEventSlotParticipantValuation) => (
      tierNumberOf(left.sportEventSlotTierId) - tierNumberOf(right.sportEventSlotTierId) || (left.tierOrderIndex ?? Infinity) - (right.tierOrderIndex ?? Infinity));
    const place = (slot: ValuedSlot, assignments: readonly (HandTierPlacement | TierAssignment)[]) => {
      for (const assignment of assignments) {
        Object.assign(this.valuationIn(slot, assignment.sportEventParticipantId), {
          sportEventSlotTierId: assignment.sportEventSlotTierId,
          tierOrderIndex: assignment.tierOrderIndex,
          // A hand placement carries no source: the calculation's basis stays as it was (#3287).
          ...('source' in assignment ? { tierAssignedSource: assignment.source } : {}),
        });
      }
    };
    return {
      findBySlot: async (slotId) => this.valuationRows.filter((row) => row.sportEventSlotId === slotId).sort(byTierPlace),
      findBySlots: async (slotIds) => this.valuationRows.filter((row) => slotIds.includes(row.sportEventSlotId)).sort(byTierPlace),
      findLastPlaces: async (tierIds, exceptRowIds) => {
        const last = new Map<string, number>();
        for (const { sportEventSlotTierId, sportEventParticipantId, tierOrderIndex } of this.valuationRows) {
          if (sportEventSlotTierId === null || tierOrderIndex === null || !tierIds.includes(sportEventSlotTierId) || exceptRowIds.includes(sportEventParticipantId)) continue;
          last.set(sportEventSlotTierId, Math.max(last.get(sportEventSlotTierId) ?? tierOrderIndex, tierOrderIndex));
        }
        return last;
      },
      findOfRows: async (slotId, _setKind, rowIds) => this.valuationRows
        .filter((row) => row.sportEventSlotId === slotId && rowIds.includes(row.sportEventParticipantId))
        .map((row) => ({ id: row.id, sportEventParticipantId: row.sportEventParticipantId, tierKey: this.tierRows.find((tier) => tier.id === row.sportEventSlotTierId)?.tierKey ?? null, price: row.price })),
      findPickValuesOfRows: async (slotId, _setKind, rowIds) => this.valuationRows
        .filter((row) => row.sportEventSlotId === slotId && rowIds.includes(row.sportEventParticipantId))
        .map((row) => ({ sportEventParticipantId: row.sportEventParticipantId, tierNumber: this.tierRows.find((tier) => tier.id === row.sportEventSlotTierId)?.tierNumber ?? null, price: row.price })),
      findIdsOfRows: async (slotId, _setKind, rowIds) => new Map(this.valuationRows
        .filter((row) => row.sportEventSlotId === slotId && rowIds.includes(row.sportEventParticipantId))
        .map((row) => [row.sportEventParticipantId, row.id])),
      findSeasonPoolRows: async () => {
        throw new Error('in-memory sport events do not model Season teams');
      },
      assignTiers: async (slot, assignments) => place(slot, assignments),
      assignSlotTiers: async ({ slot, tierSettings, assignments }) => {
        place(slot, assignments);
        this.slotTierSettings.set(slot.id, { ...tierSettings });
      },
      assignSlotPrices: async ({ slot, pricing, assignments }) => {
        for (const assignment of assignments) {
          Object.assign(this.valuationIn(slot, assignment.sportEventParticipantId), { price: assignment.price, priceAssignedSource: assignment.source });
        }
        this.slotPricings.set(slot.id, { ...pricing });
      },
      countSlotsNamingPricingProfile: unexercised('SportEventSlotParticipantValuationRepository.countSlotsNamingPricingProfile'),
      findTierKeysAndPrices: async (valuationIds) => this.valuationRows
        .filter((row) => valuationIds.includes(row.id))
        .map((row) => ({ id: row.id, tierKey: this.tierRows.find((tier) => tier.id === row.sportEventSlotTierId)?.tierKey ?? null, price: row.price })),
    };
  }

  /** The teams the event's seats hold, as `findSeatedTeams` answers; null for an event with no seat. */
  private seatedTeamsOf(sportEventId: string): ReadonlySet<string> | null {
    return this.seatedTeams.get(sportEventId) ?? (this.emptySeatCounts.has(sportEventId) ? new Set() : null);
  }

  /** One field row with everything the field read carries, as copies. */
  private fieldRow(entry: SportEventParticipant, sportLeagueId: string, seasonSlotId?: string): FieldRowWithHandValues {
    const standing = this.standingRows.find((row) => row.sportEventParticipantId === entry.id);
    // The tier-set slot's set's (#2044), or the named slot's, as a field read shows it.
    const tierSetSlotId = this.tierSlotsOf(entry.sportEventId).find((slot) => (seasonSlotId === undefined ? slot.isTierSetSlot : slot.seasonSlotId === seasonSlotId))?.id;
    const valuation = this.valuationRows.find((row) => row.sportEventSlotId === tierSetSlotId && row.sportEventParticipantId === entry.id);
    return {
      entry: { ...entry },
      participant: { ...(this.participants.find((participant) => participant.id === entry.participantId) as SportLeagueParticipant) },
      valuation: valuation ? { ...valuation } : null,
      // The fake holds no admin overrides.
      handValues: { tierOverrideId: null, priceOverrideId: null },
      standing: standing ? { ...standing } : null,
      fieldResults: this.fieldSideRows
        .filter((row) => row.sportEventParticipantId === entry.id)
        .sort((left, right) => left.roundNumber - right.roundNumber)
        .map((row) => ({
          sportEventRoundId: row.sportEventRoundId,
          roundNumber: row.roundNumber,
          gameStatus: row.gameStatus,
          gameCompletedAt: row.gameCompletedAt,
          result: {
            sportEventRoundMatchSideId: `field-side-${entry.id}-${row.roundNumber}`, sideNumber: 1, score: row.score,
            position: row.position, startPosition: row.startPosition, scoreToPar: row.scoreToPar, periodsCompleted: row.periodsCompleted, status: row.status, periodScores: [],
          },
          updatedAt: row.updatedAt,
        })),
      affiliatedWithSportLeague: this.participants.some((row) => row.id === entry.participantId && row.sportLeagueId === sportLeagueId),
      holdsSeat: this.seatedTeamsOf(entry.sportEventId)?.has(entry.participantId) ?? null,
    };
  }

  /** The match a Game is on, and the Game. */
  private requireGame(id: string): { match: SportEventRoundMatchResults; game: SportEventRoundMatchGame } {
    for (const match of this.matchRows) {
      const game = match.games.find((each) => each.id === id);
      if (game) return { match, game };
    }
    throw new Error('unknown game');
  }

  /** Replaces one Game of its match. */
  private putGame(match: SportEventRoundMatchResults, game: SportEventRoundMatchGame): void {
    match.games = [...match.games.filter((each) => each.id !== game.id), game].sort((left, right) => left.gameNumber - right.gameNumber);
  }

  gameRepo(): SportEventRoundMatchGameRepository {
    const mapped = (game: SportEventRoundMatchGame, providerCode: string) => ({
      game: copyGame(game),
      externalId: this.gameMappings.find((mapping) => mapping.sportEventRoundMatchGameId === game.id && mapping.providerCode === providerCode)?.externalId ?? null,
    });
    return {
      // In memory a Provider is named by its code alone, which stands for its id.
      // In memory a side result has no id of its own: nothing here hangs an override on one.
      findSideResultId: unexercised('SportEventRoundMatchGameRepository.findSideResultId'),
      findNamedAtProviderLeague: unexercised('SportEventRoundMatchGameRepository.findNamedAtProviderLeague'),
      findIdsOfSportLeague: unexercised('SportEventRoundMatchGameRepository.findIdsOfSportLeague'),
      addMissingProviderIds: unexercised('SportEventRoundMatchGameRepository.addMissingProviderIds'),
      // As the Prisma adapter answers them (#4035): the event's Games' ids at the provider, and the asked ids a Game of another event of its league holds.
      findProviderIdsBySportEvent: async (sportEventId, providerCode) => {
        const games = new Set(this.gameRows.filter((game) => game.sportEventId === sportEventId).map((game) => game.id));
        return this.gameMappings.filter((mapping) => mapping.providerCode === providerCode && games.has(mapping.sportEventRoundMatchGameId))
          .map((mapping) => ({ gameId: mapping.sportEventRoundMatchGameId, externalId: mapping.externalId }))
          .sort((left, right) => left.gameId.localeCompare(right.gameId));
      },
      findGameIdsByProviderExternalIds: async (sportEventId, providerCode, externalIds) => {
        const games = new Set(this.gameRows.filter((game) => game.sportEventId === sportEventId).map((game) => game.id));
        return this.gameMappings.filter((mapping) => mapping.providerCode === providerCode && externalIds.includes(mapping.externalId) && games.has(mapping.sportEventRoundMatchGameId))
          .map((mapping) => ({ gameId: mapping.sportEventRoundMatchGameId, externalId: mapping.externalId }))
          .sort((left, right) => left.gameId.localeCompare(right.gameId));
      },
      findProviderIdsHeldElsewhere: async (sportEventId, providerCode, externalIds) => {
        const leagueOf = (eventId: string) => this.events.find((event) => event.id === eventId)?.sportLeagueId;
        const elsewhere = new Set(this.gameRows.filter((game) => game.sportEventId !== sportEventId && leagueOf(game.sportEventId) === leagueOf(sportEventId)).map((game) => game.id));
        return [...new Set(externalIds)].filter((id) => this.gameMappings.some((mapping) => mapping.providerCode === providerCode && mapping.externalId === id && elsewhere.has(mapping.sportEventRoundMatchGameId))).sort();
      },
      findBySportEvent: async (sportEventId, providerCode) => this.gameRows
        .filter((game) => game.sportEventId === sportEventId)
        .sort((left, right) => left.sportEventRoundMatchId.localeCompare(right.sportEventRoundMatchId) || left.gameNumber - right.gameNumber)
        .map((game) => mapped(game, providerCode)),
      // A game id is one league's (#2678): only the asking event's league's Games are looked in.
      findGamesHeldElsewhere: async (sportEventId, providerCode, externalIds) => {
        const leagueOf = (eventId: string) => this.events.find((event) => event.id === eventId)?.sportLeagueId;
        return this.gameRows
          .filter((game) => game.sportEventId !== sportEventId && leagueOf(game.sportEventId) === leagueOf(sportEventId))
          .flatMap((game) => this.gameMappings
            .filter((mapping) => mapping.sportEventRoundMatchGameId === game.id && mapping.providerCode === providerCode && externalIds.includes(mapping.externalId))
            .map((mapping) => ({ providerGameId: mapping.externalId, sportEventRoundMatchGameId: game.id, sportEventId: game.sportEventId })));
      },
      findNotifiedGames: unexercised('SportEventRoundMatchGameRepository.findNotifiedGames'),
      applySync: async ({ sportEventId, providerCode, created, mapped: maps, moved, rescheduled, scores, periods, enterableFacts }) => {
        for (const game of created) {
          const match = this.matchRows.find((row) => row.id === game.sportEventRoundMatchId);
          if (!match) throw new Error('unknown match');
          this.putGame(match, stamp({ ...game, locksAt: game.scheduledDate ?? (game.gameNumber === 1 ? match.scheduledDate : null), status: MatchStatus.SCHEDULED, completedAt: null, movedToGameId: null, lastProviderNotificationAt: null, sides: [], sideResults: [] }));
        }
        const ids = new Set(maps.map((each) => each.externalId));
        const games = new Set(maps.map((each) => each.sportEventRoundMatchGameId));
        // Within the event's league's mapping (#2678): another league's mapping of the same id stays.
        const leagueOfGame = (gameId: string) => {
          const sportEventId = this.gameRows.find((game) => game.id === gameId)?.sportEventId;
          return this.events.find((event) => event.id === sportEventId)?.sportLeagueId;
        };
        const syncedLeague = this.events.find((event) => event.id === sportEventId)?.sportLeagueId;
        this.gameMappings = [
          ...this.gameMappings.filter((mapping) => mapping.providerCode !== providerCode || leagueOfGame(mapping.sportEventRoundMatchGameId) !== syncedLeague
            || (!ids.has(mapping.externalId) && !games.has(mapping.sportEventRoundMatchGameId))),
          ...maps.map((each) => {
            if (providerCode === null) throw new Error('A Game sync that maps provider ids names its provider.');
            return { ...each, providerCode };
          }),
        ];
        for (const { id, movedToGameId } of moved) {
          const { match, game } = this.requireGame(id);
          this.putGame(match, { ...game, movedToGameId });
        }
        for (const { id, scheduledDate, scheduledDatePrecision } of rescheduled) {
          const { match, game } = this.requireGame(id);
          this.putGame(match, { ...game, scheduledDate, scheduledDatePrecision });
        }
        for (const { id, sides, ...values } of scores) {
          const { match, game } = this.requireGame(id);
          this.putGame(match, withSideScores(match, { ...game, ...values }, sides));
        }
        // Each Game's periods of play, with its score (#2476), as a period entry writes them.
        if (enterableFacts !== null) for (const write of periods) await this.matchRepo().saveGamePeriodScores({ ...write, source: enterableFacts.source });
      },
      recordProviderNotification: async (gameIds, receivedAt) => {
        for (const match of this.matchRows) {
          match.games = match.games.map((game) => (gameIds.includes(game.id) ? { ...game, lastProviderNotificationAt: receivedAt } : game));
        }
      },
      recordEventNotification: async (sportEventIds, receivedAt) => {
        // The Games in play, as `gameInPlayWhere` picks them.
        const inPlay = (game: SportEventRoundMatchGame, match: SportEventRoundMatchResults) => {
          if (game.status === MatchStatus.IN_PROGRESS) return true;
          const kickoff = gameKickoffWithPrecisionOf(game, match);
          const event = this.events.find((row) => row.id === game.sportEventId);
          const timeZone = this.sportLeagues.find((league) => league.id === event?.sportLeagueId)?.timeZone ?? 'UTC';
          return game.status === MatchStatus.SCHEDULED && kickoff !== null && isScheduledGameDueForScores(kickoff, timeZone, receivedAt);
        };
        for (const match of this.matchRows) {
          match.games = match.games.map((game) => (sportEventIds.includes(game.sportEventId) && inPlay(game, match) ? { ...game, lastProviderNotificationAt: receivedAt } : game));
        }
      },
    };
  }

  /** The event games reader over this store (#3964), as the composition root builds it over the database. */
  eventGames(): EventGamesReader {
    return new EventGamesReader({ matches: this.matchRepo(), games: this.gameRepo() });
  }

  /** Every stored match, whole: what the reads by shape, schedule and result are cut from. */
  async wholeMatches(): Promise<SportEventRoundMatchResults[]> {
    return this.matchesOf([...new Set(this.matchRows.map((row) => row.sportEventId))]);
  }

  /** The two event-owned readers of the games, the real ones, over this store's matches. */
  gameReaders() {
    return gameReadersOver({ ...inMemoryMatchReads(() => this.wholeMatches()), ...this.matchRepo() });
  }

  /** These events' stored matches, by event, then round and match number, each a copy. */
  private matchesOf(sportEventIds: readonly string[]): SportEventRoundMatchResults[] {
    return this.matchRows
      .filter((row) => sportEventIds.includes(row.sportEventId))
      .sort((left, right) => left.sportEventId.localeCompare(right.sportEventId) || compareMatchPlaces(left, right))
      .map(copyMatch);
  }

  matchRepo(): SportEventRoundMatchRepository {
    const requireRow = (id: string) => {
      const row = this.matchRows.find((match) => match.id === id);
      if (!row) throw new Error('unknown match');
      return row;
    };
    // As the Prisma adapter does: a side given a new team takes its time (or the time of the write); the same team keeps it.
    const setTeams = (row: SportEventRoundMatchResults, teams: ReadonlyArray<MatchSideTeam & { teamSetAt?: Date | null }>) => {
      row.sides = row.sides.map((side) => {
        const team = teams.find((each) => each.sideNumber === side.sideNumber);
        if (team === undefined || team.sportEventParticipantId === side.sportEventParticipantId) return side;
        const teamSetAt = team.teamSetAt !== undefined ? team.teamSetAt : team.sportEventParticipantId === null ? null : new Date();
        return { ...side, sportEventParticipantId: team.sportEventParticipantId, teamSetAt };
      });
    };
    // A feed's write gives each Game 1 its provider id with the match (#3265), as the Prisma adapter does.
    const mapGameOnes = (write: FeedBracketWrite) => {
      this.gameMappings.push(...write.matches.flatMap((match) => (match.gameOneExternalId === null ? [] : [{ sportEventRoundMatchGameId: `${match.id}-g1`, providerCode: write.providerCode, externalId: match.gameOneExternalId }])));
    };
    const matchRowsOf = (sportEventId: string, matches: readonly SportEventRoundMatchWrite[]) => {
        const roundsByNumber = new Map(this.roundRows.filter((round) => round.sportEventId === sportEventId).map((round) => [round.roundNumber, round]));
        const roundOf = (roundNumber: number) => {
          const round = roundsByNumber.get(roundNumber);
          if (!round) throw new Error('unknown round');
          return round;
        };
        for (const match of matches) roundOf(match.roundNumber);
        // As the Prisma adapter does: each match has its sides and its Game 1.
        return matches.map(({ sides, isNeutralSite, ...match }) => {
            const stored = sides.map((side) => ({ id: `${match.id}-s${String(side.sideNumber)}`, sideNumber: side.sideNumber, sportEventParticipantId: side.sportEventParticipantId, spread: null, outcome: MatchSideOutcome.PENDING, teamSetAt: side.teamSetAt ?? null }));
            const group = match.seedGroupId === null ? undefined : [...this.eventSeedGroups.values()].flat().find((each) => each.id === match.seedGroupId);
            return stamp({
              ...match,
              seedGroupCode: group?.code ?? null,
              seedGroupName: group?.name ?? null,
              sportEventId,
              slot: roundOf(match.roundNumber).slot,
              status: MatchStatus.SCHEDULED,
              ending: MatchEnding.PLAYED,
              sides: stored,
              games: [stamp({
                id: `${match.id}-g1`, sportEventId, sportEventRoundMatchId: match.id, sportEventSlotId: `event-slot-${String(match.roundNumber)}`, gameNumber: 1,
                scheduledDate: match.scheduledDate, scheduledDatePrecision: match.scheduledDatePrecision, locksAt: match.scheduledDate, isNeutralSite, status: MatchStatus.SCHEDULED, completedAt: null, movedToGameId: null, lastProviderNotificationAt: null,
                sides: sides.map((side) => ({ sideNumber: side.sideNumber, homeAway: side.homeAway })),
                sideResults: sides.map((side, index) => ({ sportEventRoundMatchSideId: stored[index].id, sideNumber: side.sideNumber, score: null, position: null, startPosition: null, scoreToPar: null, periodsCompleted: null, status: null, periodScores: [] })),
              })],
            });
          });
    };
    return {
      ...inMemoryMatchReads(() => this.wholeMatches()),
      // As the Prisma adapter answers it (#3953): the matches less their Games, and each slot's seated teams in round, match and side order.
      findStructuresBySportEvents: async (sportEventIds) => {
        const matches = this.matchesOf(sportEventIds).map(({ games: _games, ...match }) => match);
        // Every match's sides seat their slot's teams, a FIELD round's too (the store keeps those as
        // its side results): in event, round, match and side order, as the adapter reads them.
        const roundNumberOf = (match: { sportEventId: string; slot: { seasonSlotId: string } }) => this.roundRows.find((round) => round.sportEventId === match.sportEventId && round.slot.seasonSlotId === match.slot.seasonSlotId)?.roundNumber ?? 0;
        const seated = [
          ...matches.flatMap((match) => match.sides.map((side) => ({ sportEventId: match.sportEventId, roundNumber: roundNumberOf(match), matchNumber: match.matchNumber, sideNumber: side.sideNumber, seasonSlotId: match.slot.seasonSlotId, sportEventParticipantId: side.sportEventParticipantId }))),
          ...this.fieldSideRows.filter((row) => sportEventIds.includes(row.sportEventId)).map((row) => ({ sportEventId: row.sportEventId, roundNumber: row.roundNumber, matchNumber: 1, sideNumber: row.sideNumber, seasonSlotId: row.seasonSlotId, sportEventParticipantId: row.sportEventParticipantId })),
        ].sort((left, right) => left.sportEventId.localeCompare(right.sportEventId) || left.roundNumber - right.roundNumber || left.matchNumber - right.matchNumber || left.sideNumber - right.sideNumber);
        const slotTeams = new Map<string, SeasonSlotTeam[]>();
        for (const side of seated) {
          const teams = slotTeams.get(side.seasonSlotId) ?? [];
          const participant = this.participants.find((each) => each.id === this.field.find((entry) => entry.id === side.sportEventParticipantId)?.participantId);
          if (participant !== undefined && !teams.some((team) => team.participantId === participant.id)) teams.push({ participantId: participant.id, name: participant.name });
          slotTeams.set(side.seasonSlotId, teams);
        }
        return { matches, slotTeams };
      },
      replaceBracket: async (sportEventId, write, jobs) => {
        this.backgroundJobs.push(...(jobs ?? []));
        const added = matchRowsOf(sportEventId, write.matches);
        // As the Prisma adapter does: the event's Games go with its matches.
        const goneGames = new Set(this.gameRows.filter((game) => game.sportEventId === sportEventId).map((game) => game.id));
        this.gameMappings = this.gameMappings.filter((mapping) => !goneGames.has(mapping.sportEventRoundMatchGameId));
        this.matchRows = [...this.matchRows.filter((row) => row.sportEventId !== sportEventId), ...added];
        mapGameOnes(write);
      },
      addMatches: async (sportEventId, write, jobs) => {
        this.backgroundJobs.push(...(jobs ?? []));
        this.matchRows = [...this.matchRows, ...matchRowsOf(sportEventId, write.matches)];
        mapGameOnes(write);
      },
      applyStatuses: unexercised('SportEventRoundMatchRepository.applyStatuses'),
      placeSides: async (matches, _at, jobs) => {
        this.backgroundJobs.push(...(jobs ?? []));
        for (const { id, sides } of matches) setTeams(requireRow(id), sides);
      },
      edit: async (id, { spread, gameOneHomeAway = [], kickoff }, jobs) => {
        this.backgroundJobs.push(...(jobs ?? []));
        const row = requireRow(id);
        if (kickoff !== undefined) Object.assign(row, kickoff.scheduled ?? { scheduledDate: null, scheduledDatePrecision: null });
        if (spread !== undefined) row.sides = row.sides.map((side) => (side.sideNumber === 1 ? { ...side, spread } : side));
        row.games = row.games.map((game) => (game.gameNumber !== 1 ? game : {
          ...game,
          sides: game.sides.map((side) => ({ ...side, homeAway: gameOneHomeAway.find((each) => each.sideNumber === side.sideNumber)?.homeAway ?? side.homeAway })),
        }));
      },
      applyResults: async ({ results, sideFills, standings, jobs }) => {
        this.backgroundJobs.push(...(jobs ?? []));
        // In order, so a match named twice takes its last result (`MatchResultApply`).
        for (const { id, outcomes, gameOne, completedAt, ...values } of results) {
          const row = requireRow(id);
          Object.assign(row, values);
          row.sides = row.sides.map((side) => ({ ...side, outcome: outcomes.find((each) => each.sideNumber === side.sideNumber)?.outcome ?? side.outcome }));
          if (gameOne !== null) {
            const game = row.games.find((each) => each.id === gameOne.gameId);
            if (!game) throw new Error('unknown game');
            this.putGame(row, withSideScores(row, { ...game, status: values.status, completedAt }, gameOne.scores));
          }
        }
        for (const fill of sideFills) setTeams(requireRow(fill.id), [fill]);
        for (const { sportEventParticipantId, ...standing } of standings) {
          let stored = this.standingRows.find((candidate) => candidate.sportEventParticipantId === sportEventParticipantId);
          if (!stored) {
            stored = stamp({ id: this.id('standing'), sportEventParticipantId, total: null, scoreToPar: null, ...standing });
            this.standingRows.push(stored);
          }
          Object.assign(stored, standing);
        }
      },
      saveGamePeriodScores: async ({ sportEventRoundMatchId, gameId, sides }, jobs) => {
        this.backgroundJobs.push(...(jobs ?? []));
        const row = requireRow(sportEventRoundMatchId);
        const game = row.games.find((each) => each.id === gameId);
        if (!game) throw new Error('unknown game');
        // A Game's periods of play are replaced together; its shoot-out stays.
        const withResults = withSideScores(row, game, []);
        const results = [...withResults.sideResults];
        for (const { sideNumber, periodScores } of sides) {
          const side = row.sides.find((each) => each.sideNumber === sideNumber);
          if (!side) throw new Error('unknown side');
          const index = results.findIndex((each) => each.sideNumber === sideNumber);
          const stored = index === -1 ? { sportEventRoundMatchSideId: side.id, sideNumber, score: null, position: null, startPosition: null, scoreToPar: null, periodsCompleted: null, status: null, periodScores: [] } : results[index];
          const written = { ...stored, periodScores: [...stored.periodScores.filter((period) => period.kind === PeriodKind.SHOOTOUT), ...periodScores.map((period) => ({ ...period }))] };
          if (index === -1) results.push(written);
          else results[index] = written;
        }
        // A side first written here plays NONE, as the side result row's column defaults.
        this.putGame(row, { ...game, sides: results.map(({ sideNumber }) => ({ sideNumber, homeAway: homeAwayOf(game, sideNumber) })), sideResults: results });
      },
    };
  }

  /** The FIELD Game port (#2008): a race's or a golf round's side results, and the event's standings. */
  fieldGameRepo(): FieldGameRepository {
    const entryIdsOf = (sportEventId: string) => new Set(this.field.filter((row) => row.sportEventId === sportEventId).map((row) => row.id));
    const roundGames = () => this.roundRows
      .filter((round) => this.fieldMatchStatusByRound.has(round.id))
      .map((round) => ({ seasonSlotId: round.slot.seasonSlotId, game: { sportEventId: round.sportEventId, roundNumber: round.roundNumber, gameId: `field-game-${round.id}`, status: this.fieldMatchStatusByRound.get(round.id) ?? MatchStatus.SCHEDULED } }))
      .sort((left, right) => left.game.roundNumber - right.game.roundNumber || left.game.gameId.localeCompare(right.game.gameId));
    return {
      findResults: async (sportEventId) => this.fieldSideRows
        .filter((row) => row.sportEventId === sportEventId)
        .sort((left, right) => left.roundNumber - right.roundNumber || left.sportEventParticipantId.localeCompare(right.sportEventParticipantId))
        .map(({ sportEventId: _event, sportEventRoundId: _round, ...row }) => ({ ...row })),
      findSideResults: async (sides) => this.fieldSideRows
        .filter((row) => sides.some((side) => side.gameId === row.gameId && side.sideNumber === row.sideNumber))
        .map(({ sportEventId: _event, sportEventRoundId: _round, ...row }) => ({ ...row })),
      findStandings: async (sportEventId) => {
        const entryIds = entryIdsOf(sportEventId);
        return this.standingRows
          .filter((row) => entryIds.has(row.sportEventParticipantId))
          .sort((left, right) => left.sportEventParticipantId.localeCompare(right.sportEventParticipantId))
          .map(({ updatedAt: _updated, ...row }) => ({ ...row }));
      },
      findStandingsOfRows: async (sportEventParticipantIds) => this.standingRows
        .filter((row) => sportEventParticipantIds.includes(row.sportEventParticipantId))
        .sort((left, right) => left.sportEventParticipantId.localeCompare(right.sportEventParticipantId))
        .map(({ updatedAt: _updated, ...row }) => ({ ...row })),
      hasFeedFinal: async (sportEventId) => this.feedFinalAtByEvent.has(sportEventId),
      hasUndecidedRounds: async (sportEventId) => this.roundRows.some((round) => round.sportEventId === sportEventId
        && !isMatchDecided(this.fieldMatchStatusByRound.get(round.id) ?? MatchStatus.SCHEDULED)),
      findFieldRounds: async (sportEventIds) => this.roundRows
        .filter((round) => sportEventIds.includes(round.sportEventId))
        .map((round) => ({ sportEventId: round.sportEventId, roundNumber: round.roundNumber, calledOff: ((status) => status !== undefined && isRoundCalledOff(status))(this.fieldMatchStatusByRound.get(round.id)) }))
        .sort((left, right) => left.sportEventId.localeCompare(right.sportEventId) || left.roundNumber - right.roundNumber),
      findRoundGame: async (sportEventId, roundNumber) => roundGames().find(({ game }) => game.sportEventId === sportEventId && game.roundNumber === roundNumber)?.game ?? null,
      findRoundGameById: async (sportEventId, gameId) => roundGames().find(({ game }) => game.sportEventId === sportEventId && game.gameId === gameId)?.game ?? null,
      findRoundGamesByIds: async (gameIds) => roundGames().flatMap(({ game }) => (gameIds.includes(game.gameId) ? [game] : [])),
      findRoundGamesInSlots: async (gameIds) => roundGames().flatMap(({ game, seasonSlotId }) => (gameIds.includes(game.gameId) ? [{ ...game, seasonSlotId }] : [])),
      applyResults: async (sportEventId, { games, standings, jobs, feedFinalAt, cancelUnfinished }) => {
        const entryIds = entryIdsOf(sportEventId);
        if ([...games.flatMap((game) => game.sides), ...standings].some((write) => !entryIds.has(write.sportEventParticipantId))) {
          throw new Error('unknown field row');
        }
        const now = new Date();
        const sideResults: Array<{ roundNumber: number; sportEventParticipantId: string; sideResultId: string }> = [];
        for (const game of games) {
          const round = this.roundRows.find((row) => row.sportEventId === sportEventId && row.roundNumber === game.roundNumber);
          if (!round) throw new Error(`no round ${game.roundNumber}`);
          this.fieldMatchStatusByRound.set(round.id, game.status);
          for (const side of game.sides) {
            const index = this.fieldSideRows.findIndex((candidate) => candidate.sportEventParticipantId === side.sportEventParticipantId && candidate.roundNumber === game.roundNumber);
            const existing = index === -1 ? undefined : this.fieldSideRows[index];
            const sideResultId = existing?.sideResultId ?? this.id('side-result');
            const sideNumber = existing?.sideNumber ?? this.fieldSideRows.filter((candidate) => candidate.sportEventRoundId === round.id).length + 1;
            const row = { ...side, sideResultId, gameId: `field-game-${round.id}`, sideNumber, sportEventId, sportEventRoundId: round.id, roundNumber: game.roundNumber, seasonSlotId: round.slot.seasonSlotId, gameStatus: game.status, gameCompletedAt: game.completedAt, updatedAt: now };
            if (index === -1) this.fieldSideRows.push(row);
            else this.fieldSideRows[index] = row;
            sideResults.push({ roundNumber: game.roundNumber, sportEventParticipantId: side.sportEventParticipantId, sideResultId });
          }
          for (const row of this.fieldSideRows) {
            if (row.sportEventId === sportEventId && row.roundNumber === game.roundNumber) Object.assign(row, { gameStatus: game.status, gameCompletedAt: game.completedAt });
          }
        }
        for (const { sportEventParticipantId, ...values } of standings) {
          let standing = this.standingRows.find((row) => row.sportEventParticipantId === sportEventParticipantId);
          if (!standing) {
            standing = stamp({ id: this.id('standing'), sportEventParticipantId, ...values });
            this.standingRows.push(standing);
          }
          Object.assign(standing, values);
        }
        if (cancelUnfinished) {
          for (const round of this.roundRows.filter((row) => row.sportEventId === sportEventId)) {
            if (isMatchDecided(this.fieldMatchStatusByRound.get(round.id) ?? MatchStatus.SCHEDULED)) continue;
            this.fieldMatchStatusByRound.set(round.id, MatchStatus.CANCELLED);
            for (const row of this.fieldSideRows) if (row.sportEventRoundId === round.id) row.gameStatus = MatchStatus.CANCELLED;
          }
        }
        if (feedFinalAt && !this.feedFinalAtByEvent.has(sportEventId)) this.feedFinalAtByEvent.set(sportEventId, feedFinalAt);
        this.backgroundJobs.push(...(jobs ?? []));
        return { sideResults };
      },
    };
  }
}

/** Text in code-point order, as Postgres compares the ids and the C-collated names these reads order by. */
function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * The sync's one writer of slot dates (#3884) over a test's Season slots, with no admin start fills
 * standing: what `SportEventService.importProviderSeason` writes slot dates through.
 */
export function slotDatesOver(seasons: Pick<SportLeagueSeasonRepository, 'recordSyncedSlots'> & Pick<SlotPlayWriter, 'takeSlots'>, domainEvents: Pick<DomainEvents, 'collect'> = testDomainEvents()): SeasonSlotDatesService {
  return new SeasonSlotDatesService({
    // The sync writes the slot dates it was sent; a game-led refresh is not what these tests run.
    seasons: { recordSyncedSlots: (record) => seasons.recordSyncedSlots(record), findSlotDates: unexercised('findSlotDates') },
    slotPlays: { findSlotKickoffs: unexercised('findSlotKickoffs'), findSlotIdsOfEvents: async () => new Map() },
    slotPlayWriter: { takeSlots: (slots) => seasons.takeSlots(slots) },
    // The store holds no play-in link.
    bracketSeats: { linkTestPlayInSlots: async () => undefined },
    domainEvents,
    overrides: { standingOverridesOn: async () => [] },
    findings: { raiseOverrideFlags: async () => undefined, resolveOfClosedOverrides: async () => 0 },
    now: () => new Date(),
  });
}
