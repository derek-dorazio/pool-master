/**
 * Prisma adapters for the cross-sport catalog and event-core ports (#235, #236):
 * Sport, SportLeague, SportEvent,
 * SportEventRound, SportEventParticipant, and an event slot's team tier set
 * (SportEventSlotTier, SportEventSlotParticipantValuation, #2044).
 *
 * Event result rows (standings, matches) have
 * their own adapters. The one exception is the field read (#1163): a field row comes with
 * every extension at once, mapped by those adapters' own mappers.
 */

import { SPORT_LEAGUE_ORDER } from './sport-league-order';
import { PrismaSlotProviderMatchType, type Prisma } from '@prisma/client';
import { dayOnlySlotsDueInBand, seasonSlotStartingWithinWhere, sportEventSlotDueWhere } from './prisma-season-slot-started';
import { slotLockedWhere } from './prisma-lock';
import { readEventSeats, readSeatedTeams, readSeatSeeds, seededBySeat, type EventSeatTeams } from './seat-seeds';
import { PLAY_IN_LINK_SELECT, toPlayInLink } from './prisma-bracket-seat-repository';
import { EVENT_LINK_SEASON_SLOT_SELECT, writeEventPlayInLinks } from './prisma-play-in-link-copy';
import { FIELD_ROWS, forgettingFieldRows } from './field-rows';
import { createFieldRows, createFieldRowsAndReturn, updateFieldRow, updateFieldRowsWhere } from './sport-event-participant-status';
import { calendarWeekOf, dateWindowOfMappings, windowsOfMappings, FEED_SCOPE_MATCH_TYPES, placeOfMappingRow, readMappedSeasonTypes, readSeasonDateWindow, seasonTypesOfMappings, SLOT_PROVIDER_PLACE_SELECT } from './prisma-slot-provider-place';
import type {
  PriceAssignment,
  SportEventCreate,
  SportEventParticipantCreate,
  SportEventParticipantFieldUpdates,
  SportEventParticipantFieldUpdate,
  SportEventParticipantPatch,
  FieldRowLink,
  PickSheetFieldRow,
  SportEventRow,
  SportEventScoringFamily,
  SportEventWithMatchFormats,
  SportEventPlay,
  SportEventNotice,
  SportEventFeedReference,
  SportEventName,
  DraftEventToWarn,
  SportEventAtProvider,
  SyncedSportEvent,
  BracketSyncTarget,
  PickSheetRowsQuery,
  DrawFieldRow,
  CheapestOpenRowsQuery,
  FedFieldRow,
  FedFieldWrite,
  FieldSyncTarget,
  PlayerRowsWrite,
  PlayerSetDueSlot,
  SportEventParticipantRepository,
  SportEventSlotParticipantValuationRepository,
  SportEventParticipantView,
  ScoringFieldRow,
  PickedFieldRow,
  RoundProgressRow,
  BracketTeam,
  FieldTeam,
  FieldReadEvent,
  FieldGameResultView,
  SportEventAtProviderId,
  SportEventOfLeague,
  SportEventProviderIdRow,
  SportEventReadBy,
  LeagueMappingDefinitions,
  SportEventLink,
  CoveredProviderEvent,
  SportEventProviderSummary,
  SportEventAutoReleaseCandidate,
  LiveScoreTargetRead,
  SportEventHandEntryState,
  SportEventReleaseFacts,
  ProviderNotifiedEvent,
  ProviderIdNotifiedEventQuery,
  GameNotifiedEventQuery,
  SportEventRepository,
  SportEventRoundRepository,
  SportEventRoundCreate,
  SportEventRoundSchedule,
  SportEventSlotTierCreate,
  SportEventSlotTierDefinition,
  TierPlacementCount,
  SportEventSlotTierRepository,
  SportEventStatusMoveWrite,
  SportEventEdit,
  SportEventFactsWrite,
  EventSyncedLeague,
  LeaguesOfProvider,
  SportLeagueFilters,
  SportLeagueEventDefaults,
  SportLeagueReleaseSettings,
  SportLeagueRepository,
  SportLeagueEdit,
  SportLeagueUses,
  SportLeagueSyncProvidersWrite,
  SportLeagueAddress,
  SportLeagueFeedSource,
  SeasonSlateScope,
  SportRepository,
  TierAssignment,
  HandTierPlacement,
  PickedRowValue,
  RowValuation,
  ValuationTierKeyAndPrice,
  ValuedSlot,
  EventSlotStartTiming,
  SyncingMapping,
} from '@poolmaster/shared/db';
import type {
  SeasonPoolSet,
  TierSetTemplateListing,
  EventPageNextSlot,
  AutoReleaseCheck,
  BackgroundJobRequest,
  MatchStatus,
  ProviderEventScope,
  RoundResultFacts,
  RoundResultGroup,
  Sport,
  SportConfig,
  SportEvent,
  SportEventProviderMapping,
  SportEventSlotDefinition,
  SportEventSyncDetail,
  SportEventWithRoundCount,
  SlotKind,
  SportEventParticipant,
  SportEventRound,
  SportEventSlotParticipantValuation,
  SportEventSlotTier,
  SportEventPickSetSlot,
  SportEventTierSlot,
  SportLeague,
  SportLeagueSyncProviders,
  SportLeagueSeasonSlot,
  PlayOrderSlot,
  SlotPricing,
  SlotTierSettings, CompetitionFormat, ContestStatus, EventNameShape, ProviderCode, SyncKindOffer, CalculatedFactsWrite
} from '@poolmaster/shared/domain';
import { hasSeasonSlotStarted, NOT_OVER_SEASON_SLOT_STATUSES, NOT_OVER_SPORT_EVENT_STATUSES, ACTIVE_LEAGUE_CONTEST_STATUSES, PLAYER_PICK_CONTEST_TYPES, CompetitionFieldSource, eventNameOf, chooseTierSetSlot, chooseTierSetSlots, choosePlayerSetSlots, duePlayerSetSlots, PLAYER_SET_EVENT_STATUSES, SeasonSlotStatus, compareCoveredSlots, tierSetContestTypes, TierSetKind, compareInPlayOrder, isTestEvent, EventGrouping, nextSlotToStart, PositionProviderCodeMeaning, previousSeasonIds, ProviderSyncKind, slotPeriodsOf, slotTierLayoutOf, SportEventParticipantStatus, seatsHoldingRelease, SPORT_EVENT_INITIAL_STATUS, SportEventStatus, soleItem, itemAt, sportEventEndsBy, StartPrecision, STANDING_ADMIN_OVERRIDE_STATUSES, AdminOverrideFact, isRoundOfMatchesCalledOff, IN_FIELD_STATUS, DECIDED_MATCH_STATUSES } from '@poolmaster/shared/domain';
import { CONFIRMED_GAMES_MATCH_TYPES, placesByConfirmedGames } from './slot-placement';
import { forgettingReads, fromWiderRead, memoizedRead, memoizedReadGroups, memoizedReadMany, ReadMemoKey, type ReadMemoPrefix } from '../core/request-read-memo';
import { backgroundJobsInsert, insertBackgroundJobs } from './prisma-background-job-repository';
import { TIER_PROFILE_INCLUDE, toPlatformTierProfile } from './prisma-profile-repositories';
import { applyAdminOverrideSyncEffects } from './prisma-admin-override-repository';
import { GAME_SIDE_RESULTS_INCLUDE, toGameSideResult } from './prisma-match-repositories';
import { mapToSportLeagueParticipant } from './prisma-sport-league-participant-repository';
import { LOAD_EXPECTATIONS_SELECT } from './prisma-provider-settings-repository';
import { eventKindSyncProvidersOf, inSyncKindOrder, syncingFrom, FEED_SYNC_PROVIDERS_SELECT, SYNC_MAPPINGS_WITH_PROVIDER_SELECT, ourKeysMappingsOf, syncRowsOfKind, kindMappingOf, kindSyncSelect, syncsKindFrom, PROVIDER_LEAGUE_WITH_PROVIDER_SELECT, SELECTED_MAPPING_SELECT, SYNC_PROVIDER_SELECT, syncCorrectionHoursOf, kindSyncProvidersOf, syncMappingRowOf, syncProviderCodeOf, syncProviderNameOf, eventSyncRowsOf, NAMED_AT_OUR_KEYS_COUNT, nameableAtOurKeys, type SyncProviderRow, toFeedSyncProviders, toProviderLeagueWithProvider, toSelectedProviderMapping, toSyncProviders } from './prisma-sync-provider';
import { SPORT_EVENT_SPORT_SELECT, SPORT_LEAGUE_SPORT_SELECT, sportEventSportWhere, sportOfEvent, sportUrlSegmentOfEvent } from './sport-of';
import { readFieldMatchIds } from './field-match-read';
import { eventSyncedByProvider, eventSyncedByProviders, REAL_EVENT, syncMayWrite, SYNCED_LEAGUE } from './prisma-synced-event';
import { COVERS_TEST_SLOT, FIELD_MATCH_WHERE, ROUND_EVENT_SLOT_SELECT, SEASON_SLOT_SELECT, toRoundSlot, toSeasonSlot } from './season-slot-select';
import { SLOT_PLACE_SELECT, slotPlaceOf } from './slot-place-select';
import { eventNameIn, eventNamesOf } from './event-names';
import type { ClientFor } from '../composition/model-owners';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';
import type { RowLocks } from './row-locks';


type Db = RepositoryClient;

/** A sport league as its syncs read it (`SportLeagueSyncProviders`). */
const SPORT_LEAGUE_SYNC_SELECT = { id: true, sportId: true, name: true, currentSeasonId: true, timeZone: true, isActive: true, ...SYNC_PROVIDER_SELECT } as const satisfies Prisma.SportLeagueSelect;

/**
 * A synced league's sync rows per kind (#3288), each mapping with what its provider league paces
 * (#3384); the events sync's mapping paces the league.
 */
const EVENT_SYNCED_SELECT = {
  id: true, sportId: true, name: true, currentSeasonId: true, timeZone: true, isActive: true,
  syncProviders: {
    select: {
      syncKind: true,
      sportLeagueProviderMapping: {
        select: {
          ...SELECTED_MAPPING_SELECT,
          providerLeague: {
            select: {
              ...SELECTED_MAPPING_SELECT.providerLeague.select,
              provider: { select: { ...SELECTED_MAPPING_SELECT.providerLeague.select.provider.select, syncStart: true, hasPlayerStats: true } },
              isEnabled: true,
              webhookEventSet: true,
              quietAfterMinutes: true,
              typicalGameMinutes: true,
              ...LOAD_EXPECTATIONS_SELECT,
            },
          },
        },
      },
    },
    orderBy: { syncKind: 'asc' },
  },
} satisfies Prisma.SportLeagueSelect;

type EventSyncedLeagueRow = Prisma.SportLeagueGetPayload<{ select: typeof EVENT_SYNCED_SELECT }>;

/** The league with its events sync's provider league's pace. `SYNCED_LEAGUE` answers only leagues with an events sync; the check narrows the type. */
function toEventSyncedLeague(row: EventSyncedLeagueRow): EventSyncedLeague[] {
  const { id, sportId, name, currentSeasonId, timeZone, isActive } = row;
  const events = syncMappingRowOf(row, ProviderSyncKind.EVENTS);
  if (events === null) return [];
  const { isEnabled, webhookEventSet, quietAfterMinutes, typicalGameMinutes, statCorrectionHours, syncExpectations, provider } = events.providerLeague;
  return [{
    id, sportId, name, currentSeasonId, timeZone, isActive,
    syncProviders: toSyncProviders(row),
    eventsMapping: toSelectedProviderMapping(events),
    providerLeaguePace: {
      isEnabled,
      webhookEventSet,
      quietAfterMinutes,
      typicalGameMinutes,
      statCorrectionHours,
      loadExpectations: syncExpectations,
      provider: { syncStart: provider.syncStart, hasPlayerStats: provider.hasPlayerStats },
    },
  }];
}

export class PrismaSportRepository implements SportRepository {
  constructor(private readonly prisma: ClientFor<'sportCatalog'>) {}

  async findById(id: string): Promise<SportConfig | null> {
    const row = await this.prisma.sport.findUnique({ where: { id } });
    return row ? toSport(row) : null;
  }

  async findBySport(sport: Sport): Promise<SportConfig | null> {
    const row = await this.prisma.sport.findUnique({ where: { sport } });
    return row ? toSport(row) : null;
  }

  async findAll(): Promise<SportConfig[]> {
    // In the sports' own display order (#2042).
    const rows = await this.prisma.sport.findMany({ orderBy: { displayOrder: 'asc' } });
    return rows.map(toSport);
  }
}

/**
 * Maps a sport league to a provider league where it is not yet, and answers the mapping's id: the
 * one insert of `SportLeagueProviderMapping` outside migrations, which choosing a sync's provider
 * league and a re-map onto one both call (#3288). The unique key decides what is missing.
 */
async function ensureProviderMapping(prisma: Pick<RepositoryTransactionClient, 'sportLeagueProviderMapping'>, sportLeagueId: string, providerLeagueId: string): Promise<string> {
  const mapping = await prisma.sportLeagueProviderMapping.upsert({
    where: { sportLeagueId_providerLeagueId: { sportLeagueId, providerLeagueId } },
    create: { sportLeagueId, providerLeagueId },
    update: {},
    select: { id: true },
  });
  return mapping.id;
}

export class PrismaSportLeagueRepository implements SportLeagueRepository {
  constructor(private readonly prisma: Db, private readonly locks: RowLocks) {}

  async existsById(id: string): Promise<boolean> {
    return (await this.prisma.sportLeague.findUnique({ where: { id }, select: { id: true } })) !== null;
  }

  async findSettings(id: string): Promise<SportLeague | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.sportLeagueSettings}${id}`, async () => {
      const row = await this.prisma.sportLeague.findUnique({ where: { id } });
      return row ? toSportLeague(row) : null;
    });
  }

  async findSyncProviders(ids: readonly string[]): Promise<SportLeagueSyncProviders[]> {
    if (ids.length === 0) return [];
    return memoizedReadMany(this.prisma, ReadMemoKey.sportLeagueSyncProviders, ids, async (missing) => {
      const rows = await this.prisma.sportLeague.findMany({ relationLoadStrategy: 'join', where: { id: { in: [...missing] } }, select: SPORT_LEAGUE_SYNC_SELECT });
      return rows.map(toSportLeagueSyncProviders);
    });
  }

  async findSyncProvidersOf(id: string): Promise<SportLeagueSyncProviders | null> {
    return (await this.findSyncProviders([id])).at(0) ?? null;
  }

  async findOurKeysProviderIds(sportLeagueId: string): Promise<string[]> {
    const mappings = await this.prisma.sportLeagueProviderMapping.findMany({
      relationLoadStrategy: 'join',
      where: { sportLeagueId, syncKinds: { some: {} }, providerLeague: { provider: { namesOurKeys: true } } },
      select: { providerLeague: { select: { providerId: true } } },
    });
    return [...new Set(mappings.map((mapping) => mapping.providerLeague.providerId))];
  }

  async findNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await memoizedReadMany(this.prisma, ReadMemoKey.sportLeagueName, ids, (missing) => this.prisma.sportLeague.findMany({ where: { id: { in: [...missing] } }, select: { id: true, name: true } }));
    return new Map(rows.map(({ id, name }) => [id, name]));
  }

  async findReleaseSettings(id: string): Promise<SportLeagueReleaseSettings | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.sportLeagueReleaseSettings}${id}`, () => this.prisma.sportLeague.findUnique({ where: { id }, select: { isActive: true, autoReleaseDaysBeforeStart: true, timeZone: true } }));
  }

  async findEventDefaults(id: string): Promise<SportLeagueEventDefaults | null> {
    return this.prisma.sportLeague.findUnique({ where: { id }, select: { id: true, timeZone: true, platformTierProfileId: true } });
  }

  async findCurrentSeason(id: string): Promise<Pick<SportLeague, 'name' | 'currentSeasonId'> | null> {
    return this.prisma.sportLeague.findUnique({ where: { id }, select: { name: true, currentSeasonId: true } });
  }

  async findPlayerTierProfileId(id: string): Promise<string | null> {
    const row = await this.prisma.sportLeague.findUnique({ where: { id }, select: { playerPlatformTierProfileId: true } });
    return row?.playerPlatformTierProfileId ?? null;
  }

  async findAll(filters: SportLeagueFilters): Promise<SportLeague[]> {
    const rows = await this.prisma.sportLeague.findMany({
      where: {
        ...(filters.sportId !== undefined && { sportId: filters.sportId }),
      },
      orderBy: SPORT_LEAGUE_ORDER,
    });
    return rows.map(toSportLeague);
  }

  async findEventSynced(): Promise<EventSyncedLeague[]> {
    const rows = await this.prisma.sportLeague.findMany({
      where: SYNCED_LEAGUE,
      select: EVENT_SYNCED_SELECT,
      orderBy: { name: 'asc' },
    });
    return rows.flatMap(toEventSyncedLeague);
  }

  async findScoredFromProviderLeague(providerCode: ProviderCode, providerLeagueCode: string): Promise<LeaguesOfProvider | null> {
    const mappings = await this.prisma.sportLeagueProviderMapping.findMany({
      relationLoadStrategy: 'join',
      where: { providerLeague: { code: providerLeagueCode, provider: { code: providerCode } }, syncKinds: { some: { syncKind: ProviderSyncKind.SCORES } }, sportLeague: SYNCED_LEAGUE },
      select: { sportLeagueId: true, providerLeague: { select: { providerId: true } } },
      orderBy: { sportLeagueId: 'asc' },
    });
    // A provider holds one league per code, so every mapping names the same Provider row.
    const [first] = mappings;
    return first === undefined ? null : { provider: { id: first.providerLeague.providerId, code: providerCode }, sportLeagueIds: mappings.map((mapping) => mapping.sportLeagueId) };
  }

  async countSyncedByProvider(): Promise<ReadonlyMap<ProviderCode, number>> {
    // One row per league and provider mapping any of its kinds reads: a league may read two of one
    // provider's leagues, so each provider's leagues are told apart by id.
    const rows = await this.prisma.sportLeagueProviderMapping.findMany({
      relationLoadStrategy: 'join',
      where: { syncKinds: { some: {} }, sportLeague: SYNCED_LEAGUE },
      select: { sportLeagueId: true, providerLeague: { select: { provider: { select: { code: true } } } } },
    });
    const leaguesByProvider = new Map<ProviderCode, Set<string>>();
    for (const { sportLeagueId, providerLeague: { provider: { code } } } of rows) {
      leaguesByProvider.set(code, (leaguesByProvider.get(code) ?? new Set()).add(sportLeagueId));
    }
    return new Map([...leaguesByProvider].map(([code, leagueIds]) => [code, leagueIds.size]));
  }

  async findEventsProviderCodes(ids: readonly string[]): Promise<ReadonlyMap<string, ProviderCode>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.sportLeague.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...ids] }, ...SYNCED_LEAGUE },
      select: { id: true, syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { providerLeague: { select: { provider: { select: { code: true } } } } }) },
    });
    return new Map(rows.flatMap((row) => {
      const mapping = kindMappingOf(row.syncProviders);
      return mapping === null ? [] : [[row.id, mapping.providerLeague.provider.code] as const];
    }));
  }

  async edit(id: string, updates: SportLeagueEdit, options: { jobs?: readonly BackgroundJobRequest[] } = {}): Promise<SportLeague> {
    const jobs = options.jobs ?? [];
    const data = {
        ...(updates.name !== undefined && { name: updates.name }),
        ...(updates.autoReleaseDaysBeforeStart !== undefined && { autoReleaseDaysBeforeStart: updates.autoReleaseDaysBeforeStart }),
        ...(updates.platformTierProfileId !== undefined && { platformTierProfileId: updates.platformTierProfileId }),
        ...(updates.platformPricingProfileId !== undefined && { platformPricingProfileId: updates.platformPricingProfileId }),
        ...(updates.platformScoringProfileId !== undefined && { platformScoringProfileId: updates.platformScoringProfileId }),
        ...(updates.platformRatingProfileId !== undefined && { platformRatingProfileId: updates.platformRatingProfileId }),
        ...(updates.platformLockProfileId !== undefined && { platformLockProfileId: updates.platformLockProfileId }),
        ...(updates.playerPlatformTierProfileId !== undefined && { playerPlatformTierProfileId: updates.playerPlatformTierProfileId }),
    } satisfies Prisma.SportLeagueUncheckedUpdateInput;
    const write = (db: RepositoryClient | RepositoryTransactionClient) => db.sportLeague.update({ where: { id }, data });
    // A sport event's read carries its sport league's settings, so those are forgotten too.
    return toSportLeague(await forgettingReads([ReadMemoKey.sportEvent, ReadMemoKey.sportLeague], () => (jobs.length > 0
      ? this.prisma.$transaction(async (tx) => {
        const row = await write(tx);
        await insertBackgroundJobs(tx, jobs);
        return row;
      })
      : write(this.prisma))));
  }

  async setActive(id: string, isActive: boolean): Promise<SportLeague> {
    // Written only when it changes, so a repeat switch leaves the row, and its updatedAt, as it was.
    await forgettingReads([ReadMemoKey.sportEvent, ReadMemoKey.sportLeague], () => this.prisma.sportLeague.updateMany({ where: { id, isActive: !isActive }, data: { isActive } }));
    return toSportLeague(await this.prisma.sportLeague.findUniqueOrThrow({ where: { id } }));
  }

  async setSyncProviders(id: string, write: SportLeagueSyncProvidersWrite): Promise<void> {
    const { syncKinds, providerLeagueId } = write;
    // A provider league to sync from is mapped when it is not yet, then named by each kind's row,
    // in one transaction (#1997, #3288); null removes those kinds' rows and keeps the mapping.
    await forgettingReads([ReadMemoKey.sportEvent, ReadMemoKey.sportLeague], () => this.prisma.$transaction(async (tx) => {
      await tx.sportLeagueSyncProvider.deleteMany({ where: { sportLeagueId: id, syncKind: { in: [...syncKinds] } } });
      if (providerLeagueId !== null) {
        const sportLeagueProviderMappingId = await ensureProviderMapping(tx, id, providerLeagueId);
        await tx.sportLeagueSyncProvider.createMany({
          data: syncKinds.map((syncKind) => ({ sportLeagueId: id, syncKind, sportLeagueProviderMappingId })),
        });
      }
    }));
  }

  async ensureMapping(id: string, providerLeagueId: string): Promise<string> {
    return ensureProviderMapping(this.prisma, id, providerLeagueId);
  }

  async findSyncKindOffer(id: string, providerLeagueId: string): Promise<SyncKindOffer> {
    const [positionCode, playerPickTemplate] = await Promise.all([
      this.prisma.sportLeaguePositionProviderMapping.findFirst({
        where: { sportLeagueId: id, sportLeagueProviderMapping: { providerLeagueId }, meaning: PositionProviderCodeMeaning.NAMES_POSITION },
        select: { id: true },
      }),
      this.prisma.contestConfigTemplate.findFirst({
        where: { sportLeagueId: id, contestType: { in: [...PLAYER_PICK_CONTEST_TYPES] }, active: true },
        select: { id: true },
      }),
    ]);
    return { namesPositions: positionCode !== null, offersPlayerPicks: playerPickTemplate !== null };
  }

  async findEventsProviderLeagueIds(sportLeagueIds: readonly string[]): Promise<Map<string, string>> {
    if (sportLeagueIds.length === 0) return new Map();
    // By the sync rows' own key (league, kind): a league whose events are not synced has no row.
    const rows = await this.prisma.sportLeagueSyncProvider.findMany({
      where: { sportLeagueId: { in: [...new Set(sportLeagueIds)] }, syncKind: ProviderSyncKind.EVENTS },
      select: { sportLeagueId: true, sportLeagueProviderMapping: { select: { providerLeagueId: true } } },
    });
    return new Map(rows.map((row) => [row.sportLeagueId, row.sportLeagueProviderMapping.providerLeagueId]));
  }

  async findMappingsSyncing(sportLeagueIds: readonly string[], syncKind: ProviderSyncKind): Promise<ReadonlyMap<string, SyncingMapping>> {
    if (sportLeagueIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSyncProvider.findMany({
      where: { sportLeagueId: { in: [...new Set(sportLeagueIds)] }, syncKind },
      select: { sportLeagueId: true, sportLeagueProviderMappingId: true, sportLeagueProviderMapping: { select: { providerLeagueId: true } } },
    });
    return new Map(rows.map((row) => [row.sportLeagueId, { sportLeagueProviderMappingId: row.sportLeagueProviderMappingId, providerLeagueId: row.sportLeagueProviderMapping.providerLeagueId }] as const));
  }

  async countNamingTierProfiles(profileIds: readonly string[]): Promise<Map<string, number>> {
    if (profileIds.length === 0) return new Map();
    const groups = await this.prisma.sportLeague.groupBy({ by: ['platformTierProfileId'], where: { platformTierProfileId: { in: [...profileIds] } }, _count: { _all: true } });
    return new Map(groups.map((group) => [group.platformTierProfileId, group._count._all]));
  }

  async countNamingPricingProfiles(profileIds: readonly string[]): Promise<Map<string, number>> {
    if (profileIds.length === 0) return new Map();
    const groups = await this.prisma.sportLeague.groupBy({ by: ['platformPricingProfileId'], where: { platformPricingProfileId: { in: [...profileIds] } }, _count: { _all: true } });
    return new Map(groups.map((group) => [group.platformPricingProfileId, group._count._all]));
  }

  async countNamingScoringProfiles(profileIds: readonly string[]): Promise<Map<string, number>> {
    if (profileIds.length === 0) return new Map();
    const groups = await this.prisma.sportLeague.groupBy({ by: ['platformScoringProfileId'], where: { platformScoringProfileId: { in: [...profileIds] } }, _count: { _all: true } });
    return new Map(groups.flatMap((group) => (group.platformScoringProfileId === null ? [] : [[group.platformScoringProfileId, group._count._all] as const])));
  }

  async countNamingRatingProfiles(profileIds: readonly string[]): Promise<Map<string, number>> {
    if (profileIds.length === 0) return new Map();
    const groups = await this.prisma.sportLeague.groupBy({ by: ['platformRatingProfileId'], where: { platformRatingProfileId: { in: [...profileIds] } }, _count: { _all: true } });
    return new Map(groups.flatMap((group) => (group.platformRatingProfileId === null ? [] : [[group.platformRatingProfileId, group._count._all] as const])));
  }

  async countNamingLockProfiles(profileIds: readonly string[]): Promise<Map<string, number>> {
    if (profileIds.length === 0) return new Map();
    const groups = await this.prisma.sportLeague.groupBy({ by: ['platformLockProfileId'], where: { platformLockProfileId: { in: [...profileIds] } }, _count: { _all: true } });
    return new Map(groups.map((group) => [group.platformLockProfileId, group._count._all]));
  }

  async findAddresses(ids: readonly string[]): Promise<Map<string, SportLeagueAddress>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.sportLeague.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, name: true, urlSegment: true, sport: { select: { sport: true, urlSegment: true } } },
    });
    return new Map(rows.map(({ id, name, urlSegment, sport }) => [id, { name, sport: sport.sport, sportUrlSegment: sport.urlSegment, sportLeagueUrlSegment: urlSegment }]));
  }

  async findMappingIdsSyncing(providerLeagueId: string, kind: ProviderSyncKind): Promise<string[]> {
    const mappings = await this.prisma.sportLeagueProviderMapping.findMany({ where: syncingFrom(providerLeagueId, kind), select: { id: true }, orderBy: { id: 'asc' } });
    return mappings.map((mapping) => mapping.id);
  }

  async findMappingDefinitions(sportLeagueId: string): Promise<LeagueMappingDefinitions | null> {
    const league = await this.prisma.sportLeague.findUnique({
      where: { id: sportLeagueId },
      select: {
        id: true,
        name: true,
        syncProviders: { select: { syncKind: true, sportLeagueProviderMapping: { select: { id: true, providerLeagueId: true, providerLeague: { select: { provider: { select: { id: true, code: true, name: true, namesOurKeys: true } } } } } } } },
        competitionSlots: { select: { id: true, key: true }, orderBy: { key: 'asc' } },
        positions: { select: { id: true, code: true }, orderBy: { code: 'asc' } },
        conferences: {
          select: { id: true, code: true, divisions: { select: { id: true, conferenceId: true, code: true }, orderBy: { code: 'asc' } } },
          orderBy: { code: 'asc' },
        },
        competitions: {
          select: { seedGroups: { select: { id: true, sportLeagueCompetitionId: true, code: true }, orderBy: { code: 'asc' } } },
          orderBy: { code: 'asc' },
        },
        seasons: { select: { id: true }, orderBy: { id: 'asc' } },
      },
    });
    if (league === null) return null;
    const syncMappings = new Map(inSyncKindOrder(league.syncProviders).map(({ sportLeagueProviderMapping: mapping }) => [mapping.id, { id: mapping.id, providerLeagueId: mapping.providerLeagueId, provider: mapping.providerLeague.provider }]));
    return {
      sportLeagueId: league.id,
      sportLeagueName: league.name,
      syncMappings: [...syncMappings.values()],
      seasonIds: league.seasons.map((season) => season.id),
      slots: league.competitionSlots,
      positions: league.positions,
      conferences: league.conferences.map(({ id, code }) => ({ id, code })),
      divisions: league.conferences.flatMap((conference) => conference.divisions),
      seedGroups: league.competitions.flatMap((competition) => competition.seedGroups),
    };
  }

  async deleteUnlessUsed(id: string): Promise<SportLeagueUses | null> {
    return forgettingReads(ReadMemoKey.sportLeague, () => this.prisma.$transaction(async (tx) => {
      // FOR UPDATE conflicts with the FOR KEY SHARE a child insert takes on the row it references:
      // a cup, setup, offer or event (each on the sport league) made meanwhile
      // either committed first and is counted below, or waits and then fails once the rows are gone.
      // A cup would otherwise go silently, by its cascade.
      if (!(await this.locks.sportLeague(id))) return null;
      // Each use is counted where its sport league is: a relation `_count` would group every row of
      // the child table and join the groups back, reading the whole sport event catalog.
      const uses: SportLeagueUses = {
        sportEventCount: await tx.sportEvent.count({ where: { sportLeagueId: id } }),
        contestTemplateCount: await tx.contestConfigTemplate.count({ where: { sportLeagueId: id } }),
        eventPageCount: await tx.eventPage.count({ where: { sportLeagueId: id } }),
        cupCount: await tx.cup.count({ where: { sportLeagueId: id } }),
        participantCount: await tx.sportLeagueParticipant.count({ where: { sportLeagueId: id } }),
      };
      if (Object.values(uses).some((count) => count > 0)) return uses;
      // A Season's phases restrict their phase definition's delete, its competitions their
      // competition's and its slots their slot definition's, so the league's cascade cannot take
      // them: they go first, slots before competitions before phases. A slot's admin overrides (its
      // entered start, #3498) restrict its delete, so they go before it, as a named step.
      await tx.adminOverride.deleteMany({ where: { seasonSlot: { sportLeagueId: id } } });
      await tx.sportLeagueSeasonCompetitionSlot.deleteMany({ where: { sportLeagueId: id } });
      await tx.sportLeagueSeasonCompetition.deleteMany({ where: { sportLeagueId: id } });
      await tx.sportLeagueSeasonPhase.deleteMany({ where: { sportLeagueId: id } });
      // A Season's admin overrides (its stated schedule, #2644) restrict its delete, so they go
      // before the league's cascade takes the Season.
      await tx.adminOverride.deleteMany({ where: { sportLeagueSeason: { sportLeagueId: id } } });
      // Every league's favorite of it goes with it, by the favorites' cascade (#2709).
      await tx.sportLeague.delete({ where: { id } });
      return uses;
    }));
  }
  async findFeedSource(id: string): Promise<SportLeagueFeedSource | null> {
    const row = await this.prisma.sportLeague.findUnique({
      where: { id },
      // The mapping's provider league and provider ride on this read (#3383): the sync's provider calls work for them.
      select: { name: true, participantType: true, sport: { select: { sport: true } }, ...FEED_SYNC_PROVIDERS_SELECT },
    });
    return row === null ? null : {
      name: row.name,
      sport: row.sport.sport,
      participantType: row.participantType,
      syncProviders: toFeedSyncProviders(row),
    };
  }

  async findSeasonSlateScope(sportLeagueProviderMappingId: string, providerSeasonId: string): Promise<SeasonSlateScope> {
    const [seasonTypes, dateWindow] = await Promise.all([
      readMappedSeasonTypes(this.prisma, sportLeagueProviderMappingId),
      readSeasonDateWindow(this.prisma, sportLeagueProviderMappingId, providerSeasonId),
    ]);
    return { seasonTypes, dateWindow };
  }

  async findExistingIds(ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.sportLeague.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true } });
    return rows.map((row) => row.id);
  }
}

/** What the one "has this slot started" rule (`hasSeasonSlotStarted`) reads of a Season slot. */
const SLOT_START_TIMING_SELECT = { startsAt: true, startsAtPrecision: true, status: true, isTestData: true } as const satisfies Prisma.SportLeagueSeasonCompetitionSlotSelect;

/**
 * Events with a slot not due at `after` that may be due by `by` (`seasonSlotStartingWithinWhere`,
 * #2049, #3010, #3097): a superset of the events whose next slot to start (`nextSlotToStart`) falls
 * there, which the caller narrows with that rule.
 */
function slotStillToStartWithin(after: Date, by: Date, dueInBandAfter: readonly string[]): Prisma.SportEventWhereInput {
  return {
    slots: { some: { seasonSlot: seasonSlotStartingWithinWhere(after, by, dueInBandAfter) } },
  };
}

/**
 * An event's hand-entry state from its slots' test flags and its league's sync rows: a test event
 * takes only the kinds whose provider names our keys (`eventSyncRowsOf`).
 */
function handEntryStateOfRow(row: EventSyncsRow<SyncProviderRow>): SportEventHandEntryState {
  return { testEvent: isTestEvent(row.slots.map(({ seasonSlot }) => seasonSlot)), fedKinds: kindSyncProvidersOf(eventSyncsOf(row)).map((each) => each.syncKind) };
}

/** The statuses a provider's summary counts as its active events: still to play, or under way. */
const SUMMARIZED_ACTIVE_STATUSES: ReadonlySet<string> = new Set<string>([SportEventStatus.SCHEDULED, SportEventStatus.IN_PROGRESS]);

/** A template's listing of a slot that gives the slot a player set (#2030): an active template of a type that picks from one. */
const PLAYER_SET_LISTING_WHERE = { template: { active: true, contestType: { in: tierSetContestTypes(TierSetKind.PLAYER) } } } as const satisfies Prisma.ContestConfigTemplateSlotWhereInput;

/**
 * An event slot as the player tier set build's due read takes it: what the rule for a due slot
 * (`duePlayerSetSlots`) and the one play order (`compareInPlayOrder`) read, and nothing else.
 */
const PLAYER_SET_DUE_SLOT_SELECT = {
  id: true,
  // One tier is enough to say its player set was built.
  tiers: { where: { setKind: TierSetKind.PLAYER }, take: 1, select: { id: true } },
  seasonSlot: { select: {
    id: true, status: true, startsAt: true, locksAt: true, isTestData: true, label: true,
    definition: { select: {
      key: true, slotKind: true, weekNumber: true, ...SLOT_PLACE_SELECT,
      templateSlots: { where: PLAYER_SET_LISTING_WHERE, select: { template: { select: { id: true, coverageMode: true } } } },
    } },
  } },
} as const satisfies Prisma.SportEventSlotSelect;

/** A slot of `PLAYER_SET_DUE_SLOT_SELECT` with its place in play, its player-pick listings and whether its set was built. */
function toPlayerSetDueCandidate({ id, tiers, seasonSlot }: Prisma.SportEventSlotGetPayload<{ select: typeof PLAYER_SET_DUE_SLOT_SELECT }>) {
  const { definition: { templateSlots, competition, ...definition }, status, locksAt, ...slot } = seasonSlot;
  return {
    id,
    seasonSlotId: slot.id,
    seasonSlotStatus: status,
    locksAt,
    isBuilt: tiers.length > 0,
    playerSetTemplates: templateSlots.map(({ template }) => ({ templateId: template.id, coverageMode: template.coverageMode })),
    place: { ...slot, ...definition, ...slotPlaceOf({ competition }) } satisfies PlayOrderSlot,
  };
}

/** Soonest first, and a slot with no date yet after every dated one. */
function byDateUndatedLast(left: Date | null, right: Date | null): number {
  if (left === null || right === null) return Number(left === null) - Number(right === null);
  return left.getTime() - right.getTime();
}

export class PrismaSportEventRepository implements SportEventRepository {
  constructor(private readonly prisma: Db) {}

  async findFieldSyncTarget(id: string, providerCode: ProviderCode): Promise<FieldSyncTarget | null> {
    const atProvider = { sportLeagueProviderMapping: { providerLeague: { provider: { code: providerCode } } } };
    const row = await this.prisma.sportEvent.findUnique({
      where: { id },
      select: {
        id: true, status: true, sportLeagueSeasonId: true,
        sportLeagueSeason: { select: { sportLeague: { select: { id: true, participantType: true } } } },
        slots: {
          select: { seasonSlot: { select: {
            definition: { select: {
              matchFormat: true,
              competition: { select: { fieldSource: true } },
              // Whether this provider's games reach it only as a root admin confirms them (#2154, #2349).
              providerMappings: { where: { matchType: { in: [...CONFIRMED_GAMES_MATCH_TYPES] }, ...atProvider }, select: { matchType: true }, take: 1 },
            } },
            placedGames: { where: atProvider, select: { externalId: true } },
          } } },
        },
      },
    });
    if (row === null) return null;
    const { sportLeague } = row.sportLeagueSeason;
    return {
      id: row.id,
      status: row.status,
      sportLeagueSeasonId: row.sportLeagueSeasonId,
      sportLeague: { id: sportLeague.id, participantType: sportLeague.participantType },
      slots: row.slots.map(({ seasonSlot }) => ({
        matchFormat: seasonSlot.definition.matchFormat,
        fieldSource: seasonSlot.definition.competition.fieldSource,
        placesByConfirmedGames: seasonSlot.definition.providerMappings.some((mapping) => placesByConfirmedGames(mapping.matchType)),
        placedGameIds: seasonSlot.placedGames.map((game) => game.externalId),
      })),
    };
  }

  async findLiveScoreTarget(id: string): Promise<LiveScoreTargetRead | null> {
    const row = await this.prisma.sportEvent.findUnique({
      // Joined, so the undecided Game count is a lateral subquery on the event (`UNDECIDED_GAME_SLOTS_COUNT`).
      relationLoadStrategy: 'join',
      where: { id },
      select: {
        id: true, status: true, endDate: true, endDatePrecision: true,
        _count: { select: UNDECIDED_GAME_SLOTS_COUNT },
        slots: { select: { seasonSlot: { select: { definition: { select: { slotKind: true, matchFormat: true, competition: { select: { fieldSource: true } } } } } } } },
        sportLeagueSeason: { select: { sportLeague: { select: { id: true, scoringFamily: true, timeZone: true, sport: { select: { sport: true } }, ...SYNC_PROVIDER_SELECT } } } },
      },
    });
    if (row === null) return null;
    const { sportLeague } = row.sportLeagueSeason;
    return {
      id: row.id,
      status: row.status,
      endsBy: sportEventEndsBy(row, sportLeague.timeZone),
      syncCorrectionHours: syncCorrectionHoursOf(sportLeague),
      holdsUndecidedGame: row._count.slots > 0,
      sportLeagueId: sportLeague.id,
      sport: sportLeague.sport.sport,
      scoringFamily: sportLeague.scoringFamily,
      // An event never crosses competitions (#2154), so its slots' competitions agree.
      fieldSource: row.slots.some(({ seasonSlot }) => seasonSlot.definition.competition.fieldSource === CompetitionFieldSource.SEATS)
        ? CompetitionFieldSource.SEATS
        : CompetitionFieldSource.FEED,
      slotDefinitions: row.slots.map(({ seasonSlot: { definition } }) => ({ slotKind: definition.slotKind, matchFormat: definition.matchFormat })),
    };
  }

  async existsById(id: string): Promise<boolean> {
    return (await this.prisma.sportEvent.findUnique({ where: { id }, select: { id: true } })) !== null;
  }

  async findRowById(id: string): Promise<SportEventRow | null> {
    // An event read with its slots carries its own row.
    const wider = [`${ReadMemoKey.sportEventPlay}${id}`, `${ReadMemoKey.sportEventMatchFormats}${id}`];
    const read = () => memoizedRead(this.prisma, `${ReadMemoKey.sportEventRow}${id}`, () => this.prisma.sportEvent.findUnique({ where: { id }, select: SPORT_EVENT_ROW_SELECT }));
    return fromWiderRead<SportEventRow | null>(this.prisma, wider, read);
  }

  async findRowsByIds(ids: readonly string[]): Promise<SportEventRow[]> {
    if (ids.length === 0) return [];
    return memoizedReadMany(this.prisma, ReadMemoKey.sportEventRow, ids, (missing) => this.prisma.sportEvent.findMany({ where: { id: { in: [...missing] } }, select: SPORT_EVENT_ROW_SELECT }));
  }

  async findScoringFamily(id: string): Promise<SportEventScoringFamily | null> {
    return fromWiderRead<SportEventScoringFamily | null>(this.prisma, [`${ReadMemoKey.sportEventPlay}${id}`], () => memoizedRead(this.prisma, `${ReadMemoKey.sportEventScoringFamily}${id}`, async () => {
      const row = await this.prisma.sportEvent.findUnique({
        relationLoadStrategy: 'join',
        where: { id },
        select: { id: true, sportLeagueSeason: { select: { sportLeague: { select: { scoringFamily: true } } } } },
      });
      return row === null ? null : { id: row.id, scoringFamily: row.sportLeagueSeason.sportLeague.scoringFamily };
    }));
  }

  async findSport(id: string): Promise<Sport | null> {
    const row = await this.prisma.sportEvent.findUnique({
      relationLoadStrategy: 'join',
      where: { id },
      select: { sportLeagueSeason: { select: { sportLeague: { select: SPORT_LEAGUE_SPORT_SELECT } } } },
    });
    return row === null ? null : sportOfEvent(row);
  }

  async findWithMatchFormats(id: string): Promise<SportEventWithMatchFormats | null> {
    const read = async () => (await this.findAllWithMatchFormats([id])).at(0) ?? null;
    return fromWiderRead<SportEventWithMatchFormats | null>(this.prisma, [`${ReadMemoKey.sportEventPlay}${id}`], read);
  }

  async findAllWithMatchFormats(ids: readonly string[]): Promise<SportEventWithMatchFormats[]> {
    if (ids.length === 0) return [];
    return memoizedReadMany(this.prisma, ReadMemoKey.sportEventMatchFormats, ids, async (missing) => {
      const rows = await this.prisma.sportEvent.findMany({
        relationLoadStrategy: 'join',
        where: { id: { in: [...missing] } },
        select: { ...SPORT_EVENT_ROW_SELECT, slots: { select: { seasonSlot: { select: { definition: { select: { matchFormat: true } } } } } } },
      });
      return rows.map(({ slots, ...row }) => ({ ...row, slotDefinitions: slots.map(({ seasonSlot }) => seasonSlot.definition) }));
    });
  }

  async findPlay(id: string): Promise<SportEventPlay | null> {
    return (await this.findPlays([id])).at(0) ?? null;
  }

  async findPlays(ids: readonly string[]): Promise<SportEventPlay[]> {
    if (ids.length === 0) return [];
    return memoizedReadMany(this.prisma, ReadMemoKey.sportEventPlay, ids, async (missing) => {
      const rows = await this.prisma.sportEvent.findMany({ relationLoadStrategy: 'join', where: { id: { in: [...missing] } }, select: SPORT_EVENT_PLAY_SELECT });
      return rows.map(({ slots, sportLeagueSeason, ...row }) => ({
        ...row,
        scoringFamily: sportLeagueSeason.sportLeague.scoringFamily,
        slotDefinitions: inCoveredOrder(slots).map(({ id, slotKind, matchFormat }) => ({ id, slotKind, matchFormat })),
      }));
    });
  }

  async findSlotsInPlayOrder(id: string): Promise<Array<Pick<SportEventSlotDefinition, 'id' | 'matchFormat'>>> {
    const row = await this.prisma.sportEvent.findUnique({ relationLoadStrategy: 'join', where: { id }, select: { slots: SPORT_EVENT_PLAY_SELECT.slots } });
    return inCoveredOrder(row?.slots ?? []).map((definition) => ({ id: definition.id, matchFormat: definition.matchFormat }));
  }

  async findNoticeEvents(ids: readonly string[]): Promise<SportEventNotice[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.sportEvent.findMany({ relationLoadStrategy: 'join', where: { id: { in: [...ids] } }, select: SPORT_EVENT_NOTICE_SELECT });
    return rows.map(toSportEventNotice);
  }

  async findContestEvents(ids: readonly string[]): Promise<SportEvent[]> {
    if (ids.length === 0) return [];
    return memoizedReadMany(this.prisma, ReadMemoKey.sportEventContest, ids, async (missing) => {
      const rows = await this.prisma.sportEvent.findMany({ relationLoadStrategy: 'join', where: { id: { in: [...missing] } }, include: SPORT_EVENT_INCLUDE });
      return rows.map(toSportEvent);
    });
  }

  async findWithRoundCounts(ids: readonly string[]): Promise<SportEventWithRoundCount[]> {
    if (ids.length === 0) return [];
    return memoizedReadMany(this.prisma, ReadMemoKey.sportEventRoundCount, ids, async (missing) => {
      const rows = await this.prisma.sportEvent.findMany({ relationLoadStrategy: 'join', where: { id: { in: [...missing] } }, include: SPORT_EVENT_ROUND_COUNT_INCLUDE });
      return rows.map(toSportEventWithRoundCount);
    });
  }

  async findFeedReference(id: string): Promise<SportEventFeedReference | null> {
    // An event read with its whole sync detail carries it.
    const wider = [`${ReadMemoKey.sportEventSyncDetail}${id}`, `${ReadMemoKey.sportEventBracketTarget}${id}`];
    return fromWiderRead<SportEventFeedReference | null>(this.prisma, wider, async () => {
      const row = await this.prisma.sportEvent.findUnique({ relationLoadStrategy: 'join', where: { id }, select: SPORT_EVENT_FEED_REFERENCE_SELECT });
      return row === null ? null : {
        id: row.id,
        sport: sportOfEvent(row),
        sportLeagueId: row.sportLeagueId,
        providerMappings: row.providerMappings.map(toSportEventProviderMapping),
        kindSyncProviders: kindSyncProvidersOf(eventSyncsOf(row)),
      };
    });
  }

  async findSyncDetail(sportEventId: string): Promise<SportEventSyncDetail | null> {
    return (await this.findSyncDetails([sportEventId])).at(0) ?? null;
  }

  async findSyncDetails(ids: readonly string[]): Promise<SportEventSyncDetail[]> {
    if (ids.length === 0) return [];
    return memoizedReadMany(this.prisma, ReadMemoKey.sportEventSyncDetail, ids, async (missing) => {
      // Joined, so the undecided Game count is a lateral subquery on the event (`UNDECIDED_GAME_SLOTS_COUNT`).
      const rows = await this.prisma.sportEvent.findMany({ relationLoadStrategy: 'join', where: { id: { in: [...missing] } }, select: SPORT_EVENT_SYNC_SELECT });
      return rows.map(toSportEventSyncDetail);
    });
  }

  async findBracketSyncTarget(id: string): Promise<BracketSyncTarget | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.sportEventBracketTarget}${id}`, async () => {
      const row = await this.prisma.sportEvent.findUnique({ relationLoadStrategy: 'join', where: { id }, select: { ...SPORT_EVENT_SYNC_SELECT, ...ROUND_COUNT_SELECT } });
      return row === null ? null : { ...toSportEventSyncDetail(row), roundCount: row.roundSchedule.length };
    });
  }

  async findNames(ids: readonly string[]): Promise<SportEventName[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.sportEvent.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true, sportLeagueId: true } });
    const names = await eventNamesOf(this.prisma, rows);
    return rows.map(({ id, sportLeagueId }) => ({ id, ...eventNameIn(names, id), sportLeagueId }));
  }

  async findLinks(ids: readonly string[]): Promise<SportEventLink[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.sportEvent.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...ids] } },
      select: {
        id: true,
        name: true,
        slots: { select: { seasonSlot: { select: { isTestData: true } } } },
        sportLeagueSeason: { select: { sportLeagueId: true, sportLeague: { select: SYNC_PROVIDER_SELECT } } },
        _count: NAMED_AT_OUR_KEYS_COUNT,
      },
    });
    const names = await eventNamesOf(this.prisma, rows);
    return rows.map((row) => {
      const syncs = eventSyncsOf(row);
      return { id: row.id, ...eventNameIn(names, row.id), sportLeagueId: row.sportLeagueSeason.sportLeagueId, providerCode: syncProviderCodeOf(syncs, ProviderSyncKind.EVENTS) };
    });
  }

  async findIdsByProviderRefs(providerCode: ProviderCode, sportLeagueId: string, externalIds: readonly string[]): Promise<SportEventAtProvider[]> {
    if (externalIds.length === 0) return [];
    const rows = await this.prisma.sportEventProviderMapping.findMany({
      where: { provider: { code: providerCode }, externalId: { in: [...externalIds] }, sportEvent: { sportLeagueId } },
      select: { sportEventId: true, externalId: true },
    });
    return rows.map((row) => ({ id: row.sportEventId, externalId: row.externalId }));
  }

  async findSyncedByProviderRefs(providerCode: ProviderCode, sportLeagueId: string, externalIds: readonly string[]): Promise<Array<SyncedSportEvent & { externalId: string }>> {
    if (externalIds.length === 0) return [];
    const mapped = { provider: { code: providerCode }, externalId: { in: [...externalIds] } };
    const rows = await this.prisma.sportEvent.findMany({
      relationLoadStrategy: 'join',
      where: { sportLeagueId, providerMappings: { some: mapped } },
      select: { ...SYNCED_SPORT_EVENT_SELECT, providerMappings: { where: mapped, select: { externalId: true } } },
    });
    // An event has one id per provider, so its mapping there is the one it was found by.
    return rows.flatMap((row) => row.providerMappings.map(({ externalId }) => ({ ...toSyncedSportEvent(row), externalId })));
  }

  async findSyncedByIds(ids: readonly string[]): Promise<SyncedSportEvent[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.sportEvent.findMany({ relationLoadStrategy: 'join', where: { id: { in: [...ids] } }, select: SYNCED_SPORT_EVENT_SELECT });
    return rows.map(toSyncedSportEvent);
  }

  async findIdsAtProviderId(providerCode: ProviderCode, sportLeagueId: string, externalId: string): Promise<SportEventAtProviderId[]> {
    const code = providerCode;
    return this.prisma.sportEvent.findMany({
      where: { sportLeagueSeason: { sportLeagueId }, providerMappings: { some: { provider: { code }, externalId } } },
      select: { id: true, status: true },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    });
  }

  async findIdsOfSportLeague(sportLeagueId: string): Promise<string[]> {
    const rows = await this.prisma.sportEvent.findMany({ where: { sportLeagueId }, select: { id: true }, orderBy: { id: 'asc' } });
    return rows.map((row) => row.id);
  }

  async findIdsNamedByEventsProvider(sportLeagueId: string): Promise<string[]> {
    const rows = await this.prisma.sportEvent.findMany({
      where: { sportLeagueId, providerMappings: { some: { sportLeagueProviderMapping: { syncKinds: { some: { syncKind: ProviderSyncKind.EVENTS } } } } }, ...REAL_EVENT },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => row.id);
  }

  async findReadBy({ sportLeagueProviderMappingIds, kind, eventReadId, sportLeagueSeasonIds }: SportEventReadBy): Promise<SportEventOfLeague[]> {
    if (sportLeagueProviderMappingIds.length === 0) return [];
    // By the mappings' ids, so each read starts from an indexed key rather than walking events.
    const atMappings = { sportLeagueProviderMappingId: { in: [...sportLeagueProviderMappingIds] } };
    const named = await this.prisma.sportEventProviderMapping.findMany({
      where: { externalId: eventReadId, ...atMappings, sportEvent: syncMayWrite(kind) },
      select: { sportEvent: { select: { id: true, sportLeagueId: true } } },
    });
    // The events of the Seasons it names by the id that have no id of their own there.
    const ofSeasons = sportLeagueSeasonIds.length === 0 ? [] : await this.prisma.sportEvent.findMany({
      where: { ...syncMayWrite(kind), sportLeagueSeasonId: { in: [...sportLeagueSeasonIds] }, providerMappings: { none: atMappings } },
      select: { id: true, sportLeagueId: true },
    });
    return [...named.map((row) => row.sportEvent), ...ofSeasons].sort((left, right) => left.id.localeCompare(right.id));
  }

  async addMissingProviderIds(rows: readonly SportEventProviderIdRow[]): Promise<number> {
    if (rows.length === 0) return 0;
    const { count } = await this.prisma.sportEventProviderMapping.createMany({ data: [...rows], skipDuplicates: true });
    return count;
  }

  async deleteProviderRefs(providerCode: ProviderCode, sportEventIds: readonly string[]): Promise<void> {
    const code = providerCode;
    await this.prisma.sportEventProviderMapping.deleteMany({ where: { sportEventId: { in: [...sportEventIds] }, provider: { code } } });
  }

  async findCoveredAtProvider(input: { sportLeagueSeasonId: string; sportLeagueProviderMappingId: string }): Promise<CoveredProviderEvent[]> {
    const rows = await this.prisma.sportEventProviderMapping.findMany({
      where: {
        sportLeagueProviderMappingId: input.sportLeagueProviderMappingId,
        sportEvent: {
          sportLeagueSeasonId: input.sportLeagueSeasonId,
          status: { notIn: [SportEventStatus.COMPLETED, SportEventStatus.CANCELLED] },
          // A test event is never synced (#2338), whatever covers it.
          AND: [
            { slots: { none: COVERS_TEST_SLOT } },
            { slots: { some: { seasonSlot: { contestSlots: { some: { contest: { status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] } } } } } } } },
          ],
        },
      },
      select: { externalId: true, sportEvent: { select: { id: true, startDate: true, status: true } } },
      orderBy: { externalId: 'asc' },
    });
    return rows.map((row) => ({ sportEventId: row.sportEvent.id, externalId: row.externalId, startDate: row.sportEvent.startDate, status: row.sportEvent.status }));
  }

  async findFieldFeedIds(providerCode: ProviderCode, sportLeagueId: string, sportEventIds: readonly string[]): Promise<Map<string, ReadonlySet<string>>> {
    const code = providerCode;
    const fields = new Map<string, Set<string>>();
    if (sportEventIds.length === 0) return fields;
    const rows = await this.prisma.sportEventParticipant.findMany({
      where: { sportEventId: { in: [...sportEventIds] }, status: IN_FIELD_STATUS, ...FIELD_ROWS },
      select: { sportEventId: true, participantId: true },
    });
    if (rows.length === 0) return fields;
    const mappings = await this.prisma.sportLeagueParticipantProviderMapping.findMany({
      where: { provider: { code }, sportLeagueId, participantId: { in: [...new Set(rows.map((row) => row.participantId))] } },
      select: { participantId: true, externalId: true },
    });
    const feedIdsOf = new Map<string, string[]>();
    for (const mapping of mappings) feedIdsOf.set(mapping.participantId, [...(feedIdsOf.get(mapping.participantId) ?? []), mapping.externalId]);
    for (const row of rows) {
      const field = fields.get(row.sportEventId) ?? new Set<string>();
      for (const feedId of feedIdsOf.get(row.participantId) ?? []) field.add(feedId);
      fields.set(row.sportEventId, field);
    }
    return fields;
  }

  async findFeedScope(sportEventId: string, providerCode: ProviderCode, kind: ProviderSyncKind): Promise<ProviderEventScope | null> {
    const code = providerCode;
    // The mapping the event's league's sync of `kind` reads, when it is this provider's (#2338,
    // #3288): the event's Season's id there and its slots' places, never an id held on the event.
    const event = await this.prisma.sportEvent.findUnique({
      // One statement (#3502): an override's read asks it, through Sync now's check, on every look.
      relationLoadStrategy: 'join',
      // Only an event whose league this provider syncs the kind of has a feed scope at it.
      where: { id: sportEventId, sportLeagueSeason: { sportLeague: syncsKindFrom(kind, { providerLeague: { provider: { code } } }) } },
      select: {
        // An event never crosses competitions (#2154), so any of its slots names its competition.
        // Each slot with what dates it as a calendar week (26.4d): its competition's first game, its
        // league's time zone and its definition's week and calendar-week mappings.
        slots: {
          select: { seasonSlot: { select: {
            id: true,
            seasonCompetition: { select: { firstGameAt: true, competition: { select: { id: true, eventGrouping: true, sportLeague: { select: { timeZone: true } } } } } },
            definition: { select: { weekNumber: true, providerMappings: { where: { matchType: PrismaSlotProviderMatchType.CALENDAR_WEEK }, select: { matchType: true, sportLeagueProviderMappingId: true } } } },
          } } },
          // Only for stable output: nothing reads these slots by position.
          orderBy: { sportLeagueSeasonCompetitionSlotId: 'asc' },
        },
        sportLeagueSeason: { select: { sportLeague: { select: { syncProviders: kindSyncSelect(kind, {
          id: true,
          // The provider league and its provider ride on this read (#3383): the event's reads work for them.
          providerLeague: { select: PROVIDER_LEAGUE_WITH_PROVIDER_SELECT },
          seasonMappings: { where: { season: { sportEvents: { some: { id: sportEventId } } } }, select: { providerSeasonId: true } },
          // The event's own Games' ids here (#3288): what a document of the Season's games is cut to. A moved Game's place is its newer one's.
          gameMappings: { where: { game: { movedToGameId: null, match: { sportEventId } } }, select: { externalId: true }, orderBy: { externalId: 'asc' } },
          slotMappings: {
            // Every place the league's mapping names: the event's slots' give its places, and all of
            // them the season types the league's games are asked for by (#2442). Its date window
            // mappings give the event's slots' windows (#2155).
            where: { matchType: { in: [...FEED_SCOPE_MATCH_TYPES] } },
            select: {
              ...SLOT_PROVIDER_PLACE_SELECT,
              slot: { select: { seasonSlots: { where: { eventSlot: { sportEventId } }, select: { id: true, windowStartsAt: true, windowEndsAt: true } } } },
            },
            orderBy: { id: 'asc' },
          },
        }) } } } },
      },
    });
    // An event never crosses competitions: its slots all name one.
    const competitions = new Map((event?.slots ?? []).map(({ seasonSlot }) => [seasonSlot.seasonCompetition.competition.id, seasonSlot.seasonCompetition.competition]));
    if (competitions.size > 1) throw new Error(`Sport event ${sportEventId} has slots in more than one competition.`);
    const competition = soleItem([...competitions.values()]);
    const league = event === null ? null : kindMappingOf(event.sportLeagueSeason.sportLeague.syncProviders);
    if (competition === undefined || league === null) return null;
    return {
      providerLeague: toProviderLeagueWithProvider(league.providerLeague),
      // A Season has one provider id per league mapping (the mappings' season and provider key).
      providerSeasonId: league.seasonMappings.at(0)?.providerSeasonId ?? null,
      eventGrouping: competition.eventGrouping,
      // Each place with the event's Season slot of the definition it names (#2341).
      slotPlaces: league.slotMappings.flatMap((mapping) => {
        const place = placeOfMappingRow(mapping);
        return place === null ? [] : mapping.slot.seasonSlots.map((seasonSlot) => ({ seasonSlotId: seasonSlot.id, place }));
      }),
      seasonTypes: seasonTypesOfMappings(league.slotMappings),
      dateWindow: dateWindowOfMappings(league.slotMappings),
      windows: windowsOfMappings(league.slotMappings),
      // Only a week the kind's mapping itself matches by calendar week.
      weeks: (event?.slots ?? []).flatMap(({ seasonSlot }) => {
        const week = calendarWeekOf({ ...seasonSlot, definition: { ...seasonSlot.definition, providerMappings: seasonSlot.definition.providerMappings.filter((mapping) => mapping.sportLeagueProviderMappingId === league.id) } });
        return week === null ? [] : [{ seasonSlotId: seasonSlot.id, week }];
      }),
      gameExternalIds: league.gameMappings.map((mapping) => mapping.externalId),
    };
  }

  async findPlacedGames(sportEventId: string, providerCode: ProviderCode): Promise<ReadonlyArray<{ seasonSlotId: string; providerGameId: string }>> {
    const code = providerCode;
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.findMany({
      // Only the games confirmed through the mapping the event's league reads its field from (#3288),
      // when it is this provider's, reached through the event's Season as findFeedScope reaches it,
      // never another mapping of the provider: a Season slate's events hold no provider id (#2338, #2766).
      where: { seasonSlot: { eventSlot: { sportEventId } }, sportLeagueProviderMapping: { providerLeague: { provider: { code } }, syncKinds: { some: { syncKind: ProviderSyncKind.FIELD, sportLeague: { seasons: { some: { sportEvents: { some: { id: sportEventId } } } } } } } } },
      select: { sportLeagueSeasonCompetitionSlotId: true, externalId: true },
      orderBy: { externalId: 'asc' },
    });
    return rows.map((row) => ({ seasonSlotId: row.sportLeagueSeasonCompetitionSlotId, providerGameId: row.externalId }));
  }

  async findPlayerSetDue(sportLeagueId: string, ratedAsOfSeasonSlotId: string | null, now: Date): Promise<PlayerSetDueSlot[]> {
    const events = await this.prisma.sportEvent.findMany({
      relationLoadStrategy: 'join',
      // Every due slot is one of these (`duePlayerSetSlots`): on a released event still to finish,
      // listed by a player-pick template, not cancelled, and without a set.
      where: {
        sportLeagueId,
        status: { in: [...PLAYER_SET_EVENT_STATUSES] },
        slots: { some: {
          tiers: { none: { setKind: TierSetKind.PLAYER } },
          seasonSlot: { status: { not: SeasonSlotStatus.CANCELLED }, definition: { templateSlots: { some: PLAYER_SET_LISTING_WHERE } } },
        } },
      },
      select: { id: true, status: true, slots: { select: PLAYER_SET_DUE_SLOT_SELECT } },
      orderBy: [{ startDate: 'asc' }, { name: 'asc' }],
    });
    return events.flatMap((event) => {
      const ordered = event.slots.map(toPlayerSetDueCandidate).sort((left, right) => compareInPlayOrder(left.place, right.place));
      const holding = new Set(choosePlayerSetSlots(ordered));
      const slots = ordered.map((slot) => ({ ...slot, holdsPlayerSet: holding.has(slot) }));
      const built = new Set(slots.filter((slot) => slot.isBuilt).map((slot) => slot.id));
      return duePlayerSetSlots(event, slots, built, ratedAsOfSeasonSlotId, now).map((due) => ({
        id: due.id,
        sportEventId: event.id,
        earlierSeasonSlotIds: slots.slice(0, slots.indexOf(due)).map((slot) => slot.seasonSlotId),
      }));
    });
  }

  async findDraftsWithSlotStartingWithin(after: Date, by: Date): Promise<DraftEventToWarn[]> {
    const rows = await this.prisma.sportEvent.findMany({
      relationLoadStrategy: 'join',
      where: { status: SportEventStatus.DRAFT, ...slotStillToStartWithin(after, by, await dayOnlySlotsDueInBand(this.prisma, after)) },
      select: DRAFT_EVENT_TO_WARN_SELECT,
      orderBy: [{ startDate: 'asc' }, { name: 'asc' }],
    });
    return rows.map(toDraftEventToWarn);
  }

  async findDraftToWarn(sportEventId: string): Promise<DraftEventToWarn | null> {
    const row = await this.prisma.sportEvent.findUnique({ relationLoadStrategy: 'join', where: { id: sportEventId, status: SportEventStatus.DRAFT }, select: DRAFT_EVENT_TO_WARN_SELECT });
    return row === null ? null : toDraftEventToWarn(row);
  }

  async findSlotsNotOver(sportLeagueCompetitionSlotIds: readonly string[], now: Date): Promise<EventPageNextSlot[][]> {
    if (sportLeagueCompetitionSlotIds.length === 0) return [];
    // A Season slot is shown through the event that owns it (#2010); one no event owns yet is left
    // out, and so is one whose own play is over (#2623).
    const rows = await this.prisma.sportEventSlot.findMany({
      where: {
        seasonSlot: {
          sportLeagueCompetitionSlotId: { in: [...new Set(sportLeagueCompetitionSlotIds)] },
          status: { in: [...NOT_OVER_SEASON_SLOT_STATUSES] },
        },
        sportEvent: { status: { in: [...NOT_OVER_SPORT_EVENT_STATUSES] } },
      },
      select: {
        sportLeagueSeasonCompetitionSlotId: true,
        seasonSlot: {
          select: {
            sportLeagueCompetitionSlotId: true, status: true, isTestData: true,
            startsAt: true, startsAtPrecision: true, endsAt: true, windowStartsAt: true, windowEndsAt: true,
            season: { select: { championshipYear: true } },
          },
        },
        // Its league's syncs and whether our keys name it: whether a test slot's start is fed (#3706).
        sportEvent: { select: { id: true, name: true, startDate: true, status: true, sportLeagueSeason: { select: { sportLeague: { select: SYNC_PROVIDER_SELECT } } }, _count: NAMED_AT_OUR_KEYS_COUNT } },
      },
      // Each count a lateral subquery on the event (`NAMED_AT_OUR_KEYS_COUNT`).
      relationLoadStrategy: 'join',
      orderBy: { id: 'asc' },
    });
    const names = await eventNamesOf(this.prisma, rows.map((row) => row.sportEvent));
    const slots = rows.map((row) => {
      const { seasonSlot } = row;
      // The slot's own dates, never its event's (#2623): its games', else its published window.
      const placed = seasonSlot.startsAt !== null;
      return {
        definitionId: seasonSlot.sportLeagueCompetitionSlotId,
        slot: {
          seasonSlotId: row.sportLeagueSeasonCompetitionSlotId,
          sportEventId: row.sportEvent.id,
          ...eventNameIn(names, row.sportEvent.id),
          championshipYear: seasonSlot.season.championshipYear,
          startDate: placed ? seasonSlot.startsAt : seasonSlot.windowStartsAt,
          endDate: placed ? seasonSlot.endsAt : seasonSlot.windowEndsAt,
          hasStarted: hasSeasonSlotStarted(seasonSlot, { ...row.sportEvent, kindSyncProviders: eventKindSyncProvidersOf(row.sportEvent.sportLeagueSeason.sportLeague, seasonSlot.isTestData, row.sportEvent._count) }, now),
        },
      };
    });
    return sportLeagueCompetitionSlotIds.map((definitionId) => slots
      .filter((each) => each.definitionId === definitionId)
      .map(({ slot }) => slot)
      // The slot under way comes first, then the rest soonest first, and an undated one last.
      .sort((left, right) => Number(right.hasStarted) - Number(left.hasStarted) || byDateUndatedLast(left.startDate, right.startDate)));
  }

  async findPreviousEditionIds(sportEventId: string): Promise<string[]> {
    const event = await this.prisma.sportEvent.findUnique({
      where: { id: sportEventId },
      select: { sportLeagueSeasonId: true, sportLeagueSeason: { select: { sportLeagueId: true } }, slots: { select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } } },
    });
    if (event === null || event.slots.length === 0) return [];
    const { sportLeagueId } = event.sportLeagueSeason;
    const seasons = await this.prisma.sportLeagueSeason.findMany({ where: { sportLeagueId }, select: { id: true, sportLeagueId: true, championshipYear: true } });
    const previousSeasonId = previousSeasonIds(seasons).get(event.sportLeagueSeasonId);
    if (previousSeasonId === undefined) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: {
        sportLeagueId,
        sportLeagueSeasonId: previousSeasonId,
        sportLeagueCompetitionSlotId: { in: [...new Set(event.slots.map(({ seasonSlot }) => seasonSlot.sportLeagueCompetitionSlotId))] },
        eventSlot: { isNot: null },
      },
      select: { eventSlot: { select: { sportEventId: true } } },
    });
    return [...new Set(slots.flatMap((slot) => (slot.eventSlot === null ? [] : [slot.eventSlot.sportEventId])))].sort();
  }

  async createMany(inputs: readonly SportEventCreate[], written: { ids: readonly string[]; jobs: readonly BackgroundJobRequest[] }): Promise<SportEvent[]> {
    if (inputs.length === 0) return [];
    if (written.ids.length !== inputs.length) throw new Error(`Sport events to create: ${String(inputs.length)}, ids given: ${String(written.ids.length)}.`);
    // The caller names each event's id, so the rows read back can be put back in the order given.
    const { ids } = written;
    const mappings = await this.providerMappingRows(inputs, ids);
    const rows = await this.prisma.$transaction(async (tx) => {
      await tx.sportEvent.createMany({
        data: inputs.map((input, index) => ({
          id: ids[index],
          name: input.name,
          venue: input.venue ?? null,
          location: input.location ?? null,
          format: input.format ?? null,
          startDate: input.startDate,
          endDate: input.end?.at ?? null,
          endDatePrecision: input.end?.precision ?? null,
          // A new event is a draft until it is released, whatever the column's default (#3160).
          status: SPORT_EVENT_INITIAL_STATUS,
          sportLeagueId: input.sportLeagueId,
          sportLeagueSeasonId: input.sportLeagueSeasonId,
          autoLifecycleEnabled: input.autoLifecycleEnabled,
        })),
      });
      if (mappings.length > 0) await tx.sportEventProviderMapping.createMany({ data: mappings });
      const slots = inputs.flatMap((input, index) => (input.seasonSlotIds ?? []).map((sportLeagueSeasonCompetitionSlotId) => ({
        sportEventId: itemAt(ids, index, 'event id'),
        sportLeagueSeasonId: input.sportLeagueSeasonId,
        sportLeagueSeasonCompetitionSlotId,
      })));
      if (slots.length > 0) await tx.sportEventSlot.createMany({ data: slots });
      // The read-back carries what a test event's play-in link copy needs (#3693), in the same
      // joined statement, so the copy only writes, and only for an event with a link to copy.
      const created = await tx.sportEvent.findMany({ relationLoadStrategy: 'join', where: { id: { in: [...ids] } }, include: CREATED_SPORT_EVENT_INCLUDE });
      await writeEventPlayInLinks(tx, created);
      if (written.jobs.length > 0) await insertBackgroundJobs(tx, written.jobs);
      return created;
    });
    const rowById = new Map(rows.map((row) => [row.id, row]));
    return ids.map((id) => {
      const row = rowById.get(id);
      if (!row) throw new Error(`The insert did not write sport event ${id}.`);
      return toSportEvent(row);
    });
  }

  /**
   * The provider mapping rows of each new event, in one read of their Seasons' leagues:
   * - the row the sync gives it a provider id for (#2004), under the mapping its league's events
   *   sync reads (#3288). A ref of a provider that is not that league's events provider is a broken
   *   caller, and throws before anything is written;
   * - for such an event, one under each mapping a sync of its league reads at a provider that
   *   names our own keys (#3288 slice c), whose read id is the event's own id, so that provider's
   *   documents can name the event the moment it exists. A provider the ref already gave an id is
   *   left as it is. An event with no ref is one of a Season's slate, read by its Season's id at
   *   every provider (#2338), and gets none.
   */
  private async providerMappingRows(inputs: readonly SportEventCreate[], ids: readonly string[]): Promise<Prisma.SportEventProviderMappingCreateManyInput[]> {
    const seasonIds = [...new Set(inputs.flatMap((input) => (input.providerRef === undefined ? [] : [input.sportLeagueSeasonId])))];
    if (seasonIds.length === 0) return [];
    const seasons = await this.prisma.sportLeagueSeason.findMany({
      where: { id: { in: seasonIds } },
      select: {
        id: true,
        sportLeague: {
          select: { syncProviders: SYNC_MAPPINGS_WITH_PROVIDER_SELECT },
        },
      },
    });
    const leagueOf = new Map(seasons.map((row) => [row.id, row.sportLeague]));
    return inputs.flatMap((input, index) => {
      const sportEventId = ids[index] ?? '';
      const league = leagueOf.get(input.sportLeagueSeasonId);
      const fromRef = input.providerRef === undefined ? [] : [refRowOf(input, sportEventId, league === undefined ? null : kindMappingOf(syncRowsOfKind(league.syncProviders, ProviderSyncKind.EVENTS)))];
      // Only an event its events provider names by an id of its own: a Season slate's events are read by their Season's id (#2338).
      const ourKeys = (league === undefined || fromRef.length === 0 ? [] : ourKeysMappingsOf(league.syncProviders))
        .filter((mapping) => !fromRef.some((row) => row.providerId === mapping.providerRowId))
        .map((mapping) => ({ sportEventId, providerId: mapping.providerRowId, sportLeagueProviderMappingId: mapping.sportLeagueProviderMappingId, externalId: sportEventId }));
      return [...fromRef, ...ourKeys];
    });
  }

  async edit(id: string, updates: SportEventEdit, options: { jobs?: readonly BackgroundJobRequest[] } = {}): Promise<void> {
    const jobs = options.jobs ?? [];
    const write = (db: RepositoryClient | RepositoryTransactionClient) => db.sportEvent.update({
      where: { id },
      data: {
        ...(updates.name !== undefined && { name: updates.name }),
        ...(updates.venue !== undefined && { venue: updates.venue }),
        ...(updates.location !== undefined && { location: updates.location }),
        ...(updates.format !== undefined && { format: updates.format }),
        ...(updates.startDate !== undefined && { startDate: updates.startDate }),
        ...(updates.end !== undefined && { endDate: updates.end?.at ?? null, endDatePrecision: updates.end?.precision ?? null }),
        ...(updates.autoLifecycleEnabled !== undefined && { autoLifecycleEnabled: updates.autoLifecycleEnabled }),
      },
      select: { id: true },
    });
    await forgettingReads(ReadMemoKey.sportEvent, () => (jobs.length > 0
      ? this.prisma.$transaction(async (tx) => {
        await write(tx);
        await insertBackgroundJobs(tx, jobs);
      })
      : write(this.prisma).then(() => undefined)));
  }

  async moveStatus(ids: readonly string[], move: SportEventStatusMoveWrite): Promise<string[]> {
    if (ids.length === 0) return [];
    const jobs = move.jobs ?? [];
    const write = async (db: RepositoryClient | RepositoryTransactionClient): Promise<string[]> => {
      const moved = (await db.sportEvent.updateManyAndReturn({
        where: { id: { in: [...ids] }, status: { in: [...move.from] } },
        data: {
          status: move.to,
          // A board shows the event's status, so a status move is a new version of its results (#3113).
          resultsVersion: { increment: 1 },
          // A status move's end is the moment it completes, a time of day (#3570).
          ...(move.endDate && { endDate: move.endDate, endDatePrecision: StartPrecision.DATE_TIME }),
          ...(move.release && {
            releasedAt: move.release.releasedAt,
            autoReleaseCheckedAt: move.release.autoReleaseCheck?.checkedAt ?? null,
            autoReleaseOutcome: move.release.autoReleaseCheck?.outcome ?? null,
            autoReleaseFailedChecks: move.release.autoReleaseCheck?.failedChecks ?? [],
          }),
        },
        select: { id: true },
      })).map((row) => row.id);
      if (moved.length > 0 && jobs.length > 0) await insertBackgroundJobs(db, jobs);
      return moved;
    };
    return forgettingReads(ReadMemoKey.sportEvent, () => (jobs.length > 0 ? this.prisma.$transaction(write) : write(this.prisma)));
  }

  async markFieldChanged(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    // In the writer's unit of work, as the results and schedule versions are (#3113, #3114).
    await this.prisma.sportEvent.updateMany({ where: { id: { in: [...new Set(ids)] } }, data: { fieldVersion: { increment: 1 } } });
  }

  async findIdsPlayingIn(sportLeagueSeasonCompetitionId: string): Promise<string[]> {
    const rows = await this.prisma.sportEvent.findMany({
      where: { slots: { some: { seasonSlot: { sportLeagueSeasonCompetitionId } } } },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => row.id);
  }

  async findIdsFielding(participantIds: readonly string[]): Promise<string[]> {
    if (participantIds.length === 0) return [];
    const rows = await this.prisma.sportEvent.findMany({
      where: { sportEventParticipants: { some: { participantId: { in: [...participantIds] } } } },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => row.id);
  }

  async markScheduleChanged(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    // In the writer's unit of work, as the results version is (#3113, #3114).
    await this.prisma.sportEvent.updateMany({ where: { id: { in: [...new Set(ids)] } }, data: { scheduleVersion: { increment: 1 } } });
  }

  async markResultsChanged(ids: readonly string[], jobs: readonly BackgroundJobRequest[]): Promise<void> {
    if (ids.length === 0 && jobs.length === 0) return;
    // Always called in the writer's unit of work (the derivations' results step), so both writes are its.
    // One more, never a time: two writes in one millisecond still give two versions (#3113).
    if (ids.length > 0) await this.prisma.sportEvent.updateMany({ where: { id: { in: [...ids] } }, data: { resultsVersion: { increment: 1 } } });
    if (jobs.length > 0) await insertBackgroundJobs(this.prisma, jobs);
  }

  async delete(id: string, jobs: readonly BackgroundJobRequest[]): Promise<void> {
    await forgettingReads(ReadMemoKey.sportEvent, () => this.prisma.$transaction([...this.eventDeletes(id), ...(jobs.length === 0 ? [] : [backgroundJobsInsert(this.prisma, jobs)])]));
  }

  async deleteTestSlot(seasonSlotId: string, sportEventId: string | null): Promise<void> {
    await forgettingReads(ReadMemoKey.sportEvent, () => this.prisma.$transaction([
      ...(sportEventId === null ? [] : this.eventDeletes(sportEventId)),
      this.prisma.sportLeagueSeasonCompetitionSlot.deleteMany({ where: { id: seasonSlotId, isTestData: true } }),
    ]));
  }

  /** The event's delete, children first: every child holds a RESTRICT foreign key. */
  private eventDeletes(id: string) {
    // Extension rows before their core rows. Deleting only the event row failed for any event with a round.
    const field = { sportEventParticipant: { sportEventId: id } };
    return [
      // The overrides of its Games, their sides, their box scores and its field rows before those rows (#3499, #3500, #3284):
      // their keys refuse a delete that leaves them.
      // One delete per subject, each by its own index: an OR across the joins reads the table whole.
      this.prisma.adminOverride.deleteMany({ where: { game: { sportEventId: id } } }),
      this.prisma.adminOverride.deleteMany({ where: { sideResult: { game: { sportEventId: id } } } }),
      // A player's box score stat an admin entered (#3284): its key refuses the Games' cascade to their stat rows.
      this.prisma.adminOverride.deleteMany({ where: { playerStat: { game: { sportEventId: id } } } }),
      this.prisma.adminOverride.deleteMany({ where: { fieldRow: { sportEventId: id } } }),
      // The event's own overrides (its name and venue, #3285): their key refuses the event's delete otherwise.
      this.prisma.adminOverride.deleteMany({ where: { sportEventId: id } }),
      // The bracket first: its matches name field rows and rounds.
      this.prisma.sportEventRoundMatch.deleteMany({ where: { sportEventId: id } }),
      this.prisma.sportEventParticipantStanding.deleteMany({ where: field }),
      // The overrides of its tier sets' tiers and prices before the valuations (#3287): their key refuses a delete that leaves them.
      this.prisma.adminOverride.deleteMany({ where: { valuation: { sportEventId: id } } }),
      // The slots' tier sets go with the slots, which the event's delete cascades to (#2044).
      this.prisma.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventId: id } }),
      // The field rows' overrides before the rows (#3499): their key refuses a delete that leaves them.
      this.prisma.adminOverride.deleteMany({ where: { fieldRow: { sportEventId: id } } }),
      this.prisma.sportEventParticipant.deleteMany({ where: { sportEventId: id } }),
      this.prisma.sportEventRound.deleteMany({ where: { sportEventId: id } }),
      this.prisma.sportEvent.delete({ where: { id } }),
    ];
  }

  async countParticipants(sportEventIds: readonly string[]): Promise<Map<string, number>> {
    // Remembered for the request: a contest change checks the field's size and its answer shows it.
    return memoizedReadGroups(this.prisma, ReadMemoKey.sportEventFieldCount, [...new Set(sportEventIds)], async (ids) => {
      const groups = await this.prisma.sportEventParticipant.groupBy({
        by: ['sportEventId'],
        where: { sportEventId: { in: [...ids] }, ...FIELD_ROWS },
        _count: { _all: true },
      });
      return countMap(ids, groups.map((group) => [group.sportEventId, group._count._all]));
    });
  }

  async countUntieredActiveParticipants(slot: ValuedSlot): Promise<number> {
    // A tierless row auto-tiering left beyond a capped last tier has a source (#1844): it is out of
    // the tiers by the league's layout, not waiting for one.
    return this.countActiveFieldRowsWithout(slot, {
      sportEventSlotId: slot.id,
      OR: [{ sportEventSlotTierId: { not: null } }, { tierAssignedSource: { not: null } }],
    });
  }

  async countUnpricedActiveParticipants(slot: ValuedSlot): Promise<number> {
    return this.countActiveFieldRowsWithout(slot, { sportEventSlotId: slot.id, price: { not: null } });
  }

  /** Active field rows of the slot's event with no valuation in the slot's set matching `valued`: one count. */
  private async countActiveFieldRowsWithout(
    slot: ValuedSlot,
    valued: Prisma.SportEventSlotParticipantValuationWhereInput,
  ): Promise<number> {
    return this.prisma.sportEventParticipant.count({
      where: { sportEventId: slot.sportEventId, status: IN_FIELD_STATUS, ...FIELD_ROWS, valuations: { none: valued } },
    });
  }

  async countTiers(sportEventSlotIds: readonly string[], setKinds: readonly TierSetKind[]): Promise<Map<TierSetKind, Map<string, number>>> {
    const groups = sportEventSlotIds.length === 0 || setKinds.length === 0 ? [] : await this.prisma.sportEventSlotTier.groupBy({
      by: ['sportEventSlotId', 'setKind'],
      where: { sportEventSlotId: { in: [...sportEventSlotIds] }, setKind: { in: [...setKinds] } },
      _count: { _all: true },
    });
    return new Map(setKinds.map((setKind) => [setKind, countMap(sportEventSlotIds, groups
      .filter((group) => group.setKind === setKind)
      .map((group) => [group.sportEventSlotId, group._count._all]))]));
  }

  async findHandEntryState(sportEventId: string): Promise<SportEventHandEntryState | null> {
    // Whether it covers a test slot, with its league's sync rows, which the event takes as
    // `eventSyncRowsOf` says. No slot `_count`, which groups the whole slot table and joins the
    // groups back (#2253). Its own row and its league's scoring family come with it, remembered for
    // the result entry behind this read, which asks both next (`findRowById`, `findScoringFamily`).
    const row = await this.prisma.sportEvent.findUnique({
      relationLoadStrategy: 'join',
      where: { id: sportEventId },
      select: { ...SPORT_EVENT_ROW_SELECT, slots: { select: { seasonSlot: { select: { isTestData: true } } } }, sportLeagueSeason: { select: { sportLeague: { select: { scoringFamily: true, ...SYNC_PROVIDER_SELECT } } } }, _count: NAMED_AT_OUR_KEYS_COUNT },
    });
    if (row === null) return null;
    await memoizedRead(this.prisma, `${ReadMemoKey.sportEventScoringFamily}${sportEventId}`, () => Promise.resolve({ id: sportEventId, scoringFamily: row.sportLeagueSeason.sportLeague.scoringFamily }));
    const { slots, sportLeagueSeason, _count, ...own } = row;
    await memoizedRead(this.prisma, `${ReadMemoKey.sportEventRow}${sportEventId}`, () => Promise.resolve(own));
    return handEntryStateOfRow({ slots, sportLeagueSeason, _count });
  }

  async findNameShape(sportEventId: string): Promise<EventNameShape | null> {
    const row = await this.prisma.sportEvent.findUnique({
      where: { id: sportEventId },
      select: {
        slots: {
          select: {
            seasonSlot: {
              select: {
                isTestData: true,
                definition: { select: { name: true, slotKind: true } },
                seasonCompetition: { select: { competition: { select: { id: true, name: true, eventGrouping: true } } } },
              },
            },
          },
        },
        sportLeagueSeason: { select: { sportLeague: { select: SYNC_PROVIDER_SELECT } } },
        _count: NAMED_AT_OUR_KEYS_COUNT,
      },
      relationLoadStrategy: 'join',
    });
    if (row === null) return null;
    // An event's slots are all of one competition; an event of an EVENT_PER_SLOT competition plays
    // one slot. Whether it is a test event is read from every slot, as `isTestEvent` reads it.
    const competition = soleItem([...new Map(row.slots.map(({ seasonSlot }) => [seasonSlot.seasonCompetition.competition.id, seasonSlot.seasonCompetition.competition] as const)).values()]);
    if (competition === undefined) return null;
    const handEntry = handEntryStateOfRow(row);
    if (competition.eventGrouping === EventGrouping.ONE_EVENT) return { handEntry, eventGrouping: competition.eventGrouping, competitionName: competition.name };
    const slot = soleItem(row.slots);
    if (slot === undefined) return null;
    return { handEntry, eventGrouping: competition.eventGrouping, slotKind: slot.seasonSlot.definition.slotKind, slotName: slot.seasonSlot.definition.name };
  }

  async writeFacts({ sportEventId, values, enterableFacts, jobs }: SportEventFactsWrite): Promise<void> {
    await forgettingReads(ReadMemoKey.sportEvent, async () => {
      await this.prisma.sportEvent.update({
        where: { id: sportEventId },
        data: {
          ...(values.name !== undefined && { name: values.name }),
          ...(values.venue !== undefined && { venue: values.venue }),
          ...(values.location !== undefined && { location: values.location }),
        },
        select: { id: true },
      });
      await applyAdminOverrideSyncEffects(this.prisma, enterableFacts.overrideEffects, enterableFacts.at);
      if (jobs.length > 0) await insertBackgroundJobs(this.prisma, jobs);
    });
  }

  async findSlots(sportEventIds: readonly string[]): Promise<Map<string, SportLeagueSeasonSlot[]>> {
    const onlyId = soleItem(sportEventIds);
    if (onlyId !== undefined) {
      // One event's slots need no link back to it: one joined read of the slots, their definitions and places.
      const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
        relationLoadStrategy: 'join',
        where: { eventSlot: { sportEventId: onlyId } },
        select: PLACED_SEASON_SLOT_SELECT,
      });
      return new Map([[onlyId, slotsInPlayOrder(slots)]]);
    }
    const rows = await this.prisma.sportEventSlot.findMany({
      relationLoadStrategy: 'join',
      where: { sportEventId: { in: [...sportEventIds] } },
      select: { sportEventId: true, seasonSlot: { select: PLACED_SEASON_SLOT_SELECT } },
    });
    return new Map(sportEventIds.map((id): [string, SportLeagueSeasonSlot[]] => [id, slotsInPlayOrder(rows.filter((row) => row.sportEventId === id).map((row) => row.seasonSlot))]));
  }

  async findSlotStartTiming(sportEventId: string): Promise<EventSlotStartTiming | null> {
    const row = await this.prisma.sportEvent.findUnique({
      // Joined, so `NAMED_AT_OUR_KEYS_COUNT` counts this event's rows alone.
      relationLoadStrategy: 'join',
      where: { id: sportEventId },
      select: {
        sportLeagueSeason: { select: { sportLeague: { select: { timeZone: true, ...SYNC_PROVIDER_SELECT } } } },
        slots: { select: { seasonSlot: { select: { status: true, startsAt: true, startsAtPrecision: true, isTestData: true } } } },
        _count: NAMED_AT_OUR_KEYS_COUNT,
      },
    });
    if (row === null) return null;
    return { timeZone: row.sportLeagueSeason.sportLeague.timeZone, slots: row.slots.map(({ seasonSlot }) => seasonSlot), kindSyncProviders: kindSyncProvidersOf(eventSyncsOf(row)) };
  }

  async findEmptyTierNumbers(sportEventSlotId: string): Promise<number[]> {
    const rows = await this.prisma.sportEventSlotTier.findMany({
      where: {
        sportEventSlotId,
        ...FIELD_SET,
        valuations: { none: { sportEventParticipant: { status: IN_FIELD_STATUS } } },
      },
      select: { tierNumber: true },
      orderBy: { tierNumber: 'asc' },
    });
    return rows.map((row) => row.tierNumber);
  }

  async findReleaseFacts(event: { id: string; sportLeagueId: string; format: CompetitionFormat | null }): Promise<SportEventReleaseFacts> {
    const [setups, seats, scoredFormatRows] = await Promise.all([
      // The setups a commissioner could make a contest on the event from: every setup belongs to one
      // sport league (#1825), a few dozen at most. Each with how many of its slots the event plays,
      // in the same statement, for those that pick from its tiers or under its price cap.
      this.prisma.contestConfigTemplate.findMany({
        where: { active: true, sportLeagueId: event.sportLeagueId },
        select: {
          contestType: true,
          _count: { select: { slots: { where: { definition: { seasonSlots: { some: { eventSlot: { sportEventId: event.id } } } } } } } },
        },
      }),
      // The Season seats on the event's slots (#2182): a postseason has a few dozen at most.
      this.prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({
        where: { seasonSlot: { eventSlot: { sportEventId: event.id } } },
        select: { id: true, sportLeagueSeasonCompetitionSlotId: true, seedGroupId: true, seed: true, matchNumber: true, startingSideNumber: true, seasonTeamId: true },
      }),
      // The format the feed names, among those the provider its sport league's scores sync reads scores (#2430, #3288).
      event.format === null ? Promise.resolve(null) : this.prisma.sportLeagueProviderMappingScoredFormat.count({
        where: { format: event.format, sportLeagueProviderMapping: { syncKinds: { some: { sportLeagueId: event.sportLeagueId, syncKind: ProviderSyncKind.SCORES } } } },
      }),
    ]);
    const contestSetupCount = setups.length;
    // Those that pick from its tiers or under its price cap: tiered and budget, over one of its slots.
    const rosterSetupCount = setups.filter((setup) => tierSetContestTypes(TierSetKind.FIELD).some((type) => type === setup.contestType) && setup._count.slots > 0).length;
    // A seat a ready play-in fills waits for it rather than holding release (10h.2f.2): the event's play-in links read only for a seated event.
    const links = seats.length === 0 ? [] : await this.prisma.sportLeagueSeasonCompetitionPlayInLink.findMany({
      where: { seasonSlot: { eventSlot: { sportEventId: event.id } } },
      select: PLAY_IN_LINK_SELECT,
    });
    const emptySeatCount = seats.length === 0 ? null : seatsHoldingRelease(
      seats.map((seat) => ({ seatId: seat.id, slotId: seat.sportLeagueSeasonCompetitionSlotId, seedGroupId: seat.seedGroupId, seed: seat.seed, matchNumber: seat.matchNumber, startingSideNumber: seat.startingSideNumber, participantId: seat.seasonTeamId })),
      links.map(toPlayInLink),
    );
    // A seated event's groups that take a name each Season and have none in the event's (10h.2f).
    const eventSlot = { some: { eventSlot: { sportEventId: event.id } } } as const;
    const unnamedSeedGroups = emptySeatCount === null ? [] : await this.prisma.sportLeagueCompetitionSeedGroup.findMany({
      where: { namedPerSeason: true, competition: { slots: { some: { seasonSlots: eventSlot } } }, seasonNames: { none: { seasonCompetition: { slots: eventSlot } } } },
      orderBy: { orderIndex: 'asc' },
      select: { name: true },
    });
    return { contestSetupCount, rosterSetupCount, emptySeatCount, unnamedSeedGroups: unnamedSeedGroups.map((group) => group.name), formatScored: scoredFormatRows === null ? null : scoredFormatRows > 0 };
  }

  async findAutoReleaseCandidates(now: Date, horizon: Date): Promise<SportEventAutoReleaseCandidate[]> {
    // An event is a candidate by a slot still to start within the horizon (#2049), not by its own
    // start: a late release loses only the slots already under way.
    const rows = await this.prisma.sportEvent.findMany({
      where: {
        status: SportEventStatus.DRAFT,
        sportLeagueSeason: { sportLeague: { ...SYNCED_LEAGUE, autoReleaseDaysBeforeStart: { not: null } } },
        // A test event is released by hand only (#2004).
        AND: [{ slots: { none: COVERS_TEST_SLOT } }, slotStillToStartWithin(now, horizon, await dayOnlySlotsDueInBand(this.prisma, now))],
      },
      select: {
        id: true,
        status: true,
        startDate: true,
        slots: { select: { seasonSlot: { select: SLOT_START_TIMING_SELECT } } },
        sportLeagueSeason: { select: { sportLeague: { select: { ...SYNC_PROVIDER_SELECT, autoReleaseDaysBeforeStart: true, timeZone: true } } } },
      },
      orderBy: { id: 'asc' },
    });
    return rows.flatMap((row) => {
      const { autoReleaseDaysBeforeStart, timeZone } = row.sportLeagueSeason.sportLeague;
      const syncProviderCode = syncProviderCodeOf(row.sportLeagueSeason.sportLeague, ProviderSyncKind.EVENTS);
      // A real event (test events are released by hand), so it takes every kind its league syncs.
      const nextStart = nextSlotToStart(row.slots.map((slot) => slot.seasonSlot), { ...row, kindSyncProviders: kindSyncProvidersOf(row.sportLeagueSeason.sportLeague) }, timeZone, now);
      if (syncProviderCode === null || autoReleaseDaysBeforeStart === null || nextStart === null) return [];
      return [{ id: row.id, nextSlotStart: nextStart, syncProviderCode, autoReleaseDaysBeforeStart }];
    });
  }

  async recordAutoReleaseCheck(sportEventId: string, check: AutoReleaseCheck | null): Promise<void> {
    await forgettingReads(ReadMemoKey.sportEvent, () => this.prisma.sportEvent.update({
      where: { id: sportEventId },
      data: {
        autoReleaseCheckedAt: check?.checkedAt ?? null,
        autoReleaseOutcome: check?.outcome ?? null,
        autoReleaseFailedChecks: check?.failedChecks ?? [],
      },
      select: { id: true },
    }));
  }

  async findAutoReleaseCheck(sportEventId: string): Promise<AutoReleaseCheck | null> {
    const row = await this.prisma.sportEvent.findUnique({
      where: { id: sportEventId },
      select: { autoReleaseCheckedAt: true, autoReleaseOutcome: true, autoReleaseFailedChecks: true },
    });
    // The check constraint sets the time and the outcome together.
    if (row?.autoReleaseCheckedAt == null || row.autoReleaseOutcome === null) return null;
    return { checkedAt: row.autoReleaseCheckedAt, outcome: row.autoReleaseOutcome, failedChecks: row.autoReleaseFailedChecks };
  }

  async countContests(sportEventIds: readonly string[]): Promise<Map<string, number>> {
    // A contest covers an event's slots (#2014), so each contest counts once per event however
    // many of its slots it covers.
    const slots = await this.prisma.sportEventSlot.findMany({
      where: { sportEventId: { in: [...sportEventIds] } },
      select: { sportEventId: true, seasonSlot: { select: { contestSlots: { select: { contestId: true } } } } },
    });
    const contestsByEvent = new Map<string, Set<string>>();
    for (const slot of slots) {
      const contests = contestsByEvent.get(slot.sportEventId) ?? new Set<string>();
      for (const { contestId } of slot.seasonSlot.contestSlots) contests.add(contestId);
      contestsByEvent.set(slot.sportEventId, contests);
    }
    return countMap(sportEventIds, [...contestsByEvent].map(([sportEventId, contests]) => [sportEventId, contests.size]));
  }

  async countBySportLeagues(sportLeagueIds: readonly string[]): Promise<Map<string, number>> {
    // groupBy cannot group through a relation, so the events are counted per Season and the
    // Seasons folded into their sport league.
    const seasons = await this.prisma.sportLeagueSeason.findMany({
      where: { sportLeagueId: { in: [...sportLeagueIds] } },
      select: { id: true, sportLeagueId: true },
    });
    const groups = await this.prisma.sportEvent.groupBy({
      by: ['sportLeagueSeasonId'],
      where: { sportLeagueSeasonId: { in: seasons.map((row) => row.id) } },
      _count: { _all: true },
    });
    const leagueBySeason = new Map(seasons.map((row) => [row.id, row.sportLeagueId]));
    const counts = new Map(sportLeagueIds.map((id) => [id, 0]));
    for (const group of groups) {
      const sportLeagueId = leagueBySeason.get(group.sportLeagueSeasonId);
      if (sportLeagueId) counts.set(sportLeagueId, (counts.get(sportLeagueId) ?? 0) + group._count._all);
    }
    return counts;
  }

  async summarizeByProviders(providerCodes: readonly ProviderCode[]): Promise<Map<ProviderCode, SportEventProviderSummary>> {
    // A provider's events are those it syncs (#2338): a game league's events are found by their
    // Season slots and carry no event mapping.
    const summaryOf = new Map<ProviderCode, SportEventProviderSummary>();
    if (providerCodes.length > 0) {
      // Two reads however many providers are asked (#3150): each league's events by status, then
      // which provider syncs each league.
      const byLeague = await this.prisma.sportEvent.groupBy({
        by: ['sportLeagueId', 'status'],
        where: eventSyncedByProviders([...providerCodes], ProviderSyncKind.EVENTS),
        _count: { _all: true },
        _max: { updatedAt: true },
      });
      const leagues = byLeague.length === 0 ? [] : await this.prisma.sportLeague.findMany({
        relationLoadStrategy: 'join',
        where: { id: { in: [...new Set(byLeague.map((row) => row.sportLeagueId))] } },
        select: { id: true, syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { providerLeague: { select: { provider: { select: { code: true } } } } }) },
      });
      const providerCodeOfLeague = new Map(leagues.flatMap((league) => {
        const code = kindMappingOf(league.syncProviders)?.providerLeague.provider.code;
        return code === undefined || !providerCodes.includes(code) ? [] : [[league.id, code] as const];
      }));
      for (const row of byLeague) {
        const providerCode = providerCodeOfLeague.get(row.sportLeagueId);
        if (providerCode === undefined) continue;
        const sofar = summaryOf.get(providerCode) ?? { activeEventCount: 0, lastChangedAt: null };
        const changedAt = row._max.updatedAt;
        summaryOf.set(providerCode, {
          activeEventCount: sofar.activeEventCount + (SUMMARIZED_ACTIVE_STATUSES.has(row.status) ? row._count._all : 0),
          lastChangedAt: changedAt !== null && (sofar.lastChangedAt === null || changedAt > sofar.lastChangedAt) ? changedAt : sofar.lastChangedAt,
        });
      }
    }
    return new Map(providerCodes.map((providerCode) => [providerCode, summaryOf.get(providerCode) ?? { activeEventCount: 0, lastChangedAt: null }]));
  }


  async findNotifiedEventsByProviderId(query: ProviderIdNotifiedEventQuery): Promise<ProviderNotifiedEvent[]> {
    const providerCode = query.providerCode;
    // An event's own notification names it by the provider's id for it.
    const rows = await this.prisma.sportEvent.findMany({
      where: {
        ...sportEventSportWhere(query.sport),
        providerMappings: { some: { provider: { code: providerCode }, externalId: query.externalId } },
        ...(query.startedBy === undefined ? LIVE_EVENTS : liveOrDueToStart(query.startedBy, await dayOnlySlotsDueInBand(this.prisma, query.startedBy))),
      },
      select: notifiedEventSelect(providerCode),
    });
    return rows.map((row) => toNotifiedEvent(row, query.providerCode));
  }

  async findNotifiedEventsOfGames(query: GameNotifiedEventQuery): Promise<ProviderNotifiedEvent[]> {
    if (query.sportEventIds.length === 0) return [];
    const providerCode = query.providerCode;
    // A game's notification names the events of its Games, which the provider syncs whether or not
    // it has an id of its own for the event: a game league's slate events have none (#2338).
    const rows = await this.prisma.sportEvent.findMany({
      where: {
        ...sportEventSportWhere(query.sport),
        id: { in: [...query.sportEventIds] },
        ...eventSyncedByProvider(providerCode, ProviderSyncKind.SCORES),
        ...(query.startedBy === undefined ? LIVE_EVENTS : liveOrDueToStart(query.startedBy, await dayOnlySlotsDueInBand(this.prisma, query.startedBy))),
      },
      select: notifiedEventSelect(providerCode),
    });
    return rows.map((row) => toNotifiedEvent(row, query.providerCode));
  }

  async findIdsWithContestsAtCutoff(now: Date, contestStatuses: readonly ContestStatus[], finishedEventContestStatuses: readonly ContestStatus[]): Promise<string[]> {
    const coveredBy = (statuses: readonly ContestStatus[]) => ({ slots: { some: { seasonSlot: { contestSlots: { some: { contest: { status: { in: [...statuses] } } } } } } } });
    const rows = await this.prisma.sportEvent.findMany({
      where: {
        // Held events too (#2642): a hold stops only the event's own status, never its contests going live.
        OR: [
          { status: SportEventStatus.IN_PROGRESS, ...coveredBy(contestStatuses) },
          // Scheduled, with a slot whose lock has passed (#3078): never the event's computed start
          // (#2985), its slots' starts or the feed's status.
          { status: SportEventStatus.SCHEDULED, AND: [{ slots: { some: { seasonSlot: slotLockedWhere(now) } } }], ...coveredBy(contestStatuses) },
          // A finished event whose contest never went live (#2927): its go-live job was lost.
          { status: SportEventStatus.COMPLETED, ...coveredBy(finishedEventContestStatuses) },
        ],
      },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }
}

export class PrismaSportEventRoundRepository implements SportEventRoundRepository {
  constructor(private readonly prisma: Db) {}

  async findResultFacts(sportEventId: string): Promise<Map<string, RoundResultFacts>> {
    // A match keeps no completion time (#2047): its Games' are read with it.
    const matches = await this.prisma.sportEventRoundMatch.findMany({
      where: { sportEventId },
      select: { sportEventRoundId: true, status: true, games: { select: { completedAt: true } } },
    });
    const facts = new Map<string, { matches: RoundResultGroup<MatchStatus>[] }>();
    const factsOf = (roundId: string) => {
      const existing = facts.get(roundId);
      if (existing) return existing;
      const created = { matches: [] };
      facts.set(roundId, created);
      return created;
    };
    for (const match of matches) {
      const roundFacts = factsOf(match.sportEventRoundId);
      let group = roundFacts.matches.find((each) => each.status === match.status);
      if (group === undefined) {
        group = { status: match.status, count: 0, lastCompletedAt: null };
        roundFacts.matches.push(group);
      }
      group.count += 1;
      for (const { completedAt } of match.games) {
        if (completedAt !== null && (group.lastCompletedAt === null || completedAt > group.lastCompletedAt)) group.lastCompletedAt = completedAt;
      }
    }
    return facts;
  }

  /** One statement: each round joined to its Matches' statuses; `isRoundOfMatchesCalledOff` decides. */
  async countCalledOffRounds(sportEventIds: readonly string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (sportEventIds.length === 0) return counts;
    const rounds = await this.prisma.sportEventRound.findMany({
      relationLoadStrategy: 'join',
      where: { sportEventId: { in: [...new Set(sportEventIds)] } },
      select: { sportEventId: true, matches: { select: { status: true } } },
    });
    for (const { sportEventId, matches } of rounds) {
      if (isRoundOfMatchesCalledOff(matches.map(({ status }) => status))) counts.set(sportEventId, (counts.get(sportEventId) ?? 0) + 1);
    }
    return counts;
  }

  async findBySportEvent(sportEventId: string): Promise<SportEventRound[]> {
    const rows = await this.prisma.sportEventRound.findMany({
      where: { sportEventId },
      include: ROUND_SLOT_INCLUDE,
      orderBy: { roundNumber: 'asc' },
    });
    return rows.map(toSportEventRound);
  }

  async findByNumber(sportEventId: string, roundNumber: number): Promise<SportEventRound | null> {
    const row = await this.prisma.sportEventRound.findUnique({ where: { sportEventId_roundNumber: { sportEventId, roundNumber } }, include: ROUND_SLOT_INCLUDE });
    return row === null ? null : toSportEventRound(row);
  }

  async findIdByNumber(sportEventId: string, roundNumber: number): Promise<string | null> {
    const row = await this.prisma.sportEventRound.findUnique({ where: { sportEventId_roundNumber: { sportEventId, roundNumber } }, select: { id: true } });
    return row?.id ?? null;
  }

  async findBySportEvents(sportEventIds: readonly string[]): Promise<SportEventRound[]> {
    if (sportEventIds.length === 0) return [];
    const rows = await this.prisma.sportEventRound.findMany({
      where: { sportEventId: { in: [...new Set(sportEventIds)] } },
      include: ROUND_SLOT_INCLUDE,
      orderBy: [{ sportEventId: 'asc' }, { roundNumber: 'asc' }],
    });
    return rows.map(toSportEventRound);
  }

  async createMany(rounds: readonly SportEventRoundCreate[]): Promise<void> {
    if (rounds.length === 0) return;
    // Each round's event slot row, found by its event and Season slot: one read for every round.
    const eventSlots = await this.prisma.sportEventSlot.findMany({
      where: { sportEventId: { in: [...new Set(rounds.map((round) => round.sportEventId))] } },
      select: { id: true, sportEventId: true, sportLeagueSeasonCompetitionSlotId: true },
    });
    // A Season slot is covered by one event at most, so it names its event slot row.
    const eventSlotOf = new Map(eventSlots.map((row) => [row.sportLeagueSeasonCompetitionSlotId, row]));
    await this.prisma.sportEventRound.createMany({
      data: rounds.map((round) => ({
        sportEventSlotId: requiredEventSlotId(eventSlotOf, round),
        sportEventId: round.sportEventId,
        roundNumber: round.roundNumber,
        scheduledDate: round.scheduledDate,
        scheduledEndAt: round.scheduledEndAt ?? null,
      })),
    });
  }

  async reschedule(sportEventId: string, rounds: readonly SportEventRoundSchedule[]): Promise<void> {
    // poolmaster-allow-query-in-loop: one event's handful of rounds (per-row values, one transaction)
    await this.prisma.$transaction(rounds.map((round) => this.prisma.sportEventRound.update({
      where: { sportEventId_roundNumber: { sportEventId, roundNumber: round.roundNumber } },
      data: {
        scheduledDate: round.scheduledDate,
        ...(round.scheduledEndAt !== undefined && { scheduledEndAt: round.scheduledEndAt }),
      },
    })));
  }
}

/**
 * A slot's team (FIELD) set (#2030): every tier and valuation write of the repositories below is
 * of it, and every read but the tier and valuation reads that name a set kind. A player set is
 * written by `PrismaPlayerTierSetRepository` alone.
 */
const FIELD_SET = { setKind: TierSetKind.FIELD } as const satisfies Prisma.SportEventSlotTierWhereInput & Prisma.SportEventSlotParticipantValuationWhereInput;

/** Where a set's tier rows are remembered for the request, by its kind: the player rows under the team rows' prefix. */
const SLOT_TIERS_MEMO_KEY = {
  [TierSetKind.FIELD]: ReadMemoKey.sportEventSlotTiers,
  [TierSetKind.PLAYER]: ReadMemoKey.sportEventSlotPlayerTiers,
} as const satisfies Record<TierSetKind, ReadMemoPrefix>;

/** A field in seed order, unseeded last, then by name. */
const FIELD_ORDER = [
  { seedNumber: { sort: 'asc', nulls: 'last' } },
  { participant: { name: 'asc' } },
] satisfies Prisma.SportEventParticipantOrderByWithRelationInput[];

/** The contest types whose templates give a slot a set, of either kind (#2044, #2030). */
const SET_READING_CONTEST_TYPES = [...tierSetContestTypes(TierSetKind.FIELD), ...tierSetContestTypes(TierSetKind.PLAYER)];

/**
 * A Season slot as the tier-set rules read it (#2044, #2030): its place in play, and the active
 * templates of its league that list its definition and pick from a tier set
 * (`tierSetContestTypes`), with their coverage and contest type.
 */
/** A Season slot with where its definition sits in play (`SLOT_PLACE_SELECT`), so slots are put in the one play order. */
const PLACED_SEASON_SLOT_SELECT = {
  ...SEASON_SLOT_SELECT,
  definition: { select: { ...SEASON_SLOT_SELECT.definition.select, ...SLOT_PLACE_SELECT } },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotSelect;

type PlacedSeasonSlotRow = Prisma.SportLeagueSeasonCompetitionSlotGetPayload<{ select: typeof PLACED_SEASON_SLOT_SELECT }>;

/** A Season slot read with its definition's place, as the slot and its place in the one play order (`compareInPlayOrder`). */
function placedSeasonSlot(row: PlacedSeasonSlotRow): { seasonSlot: SportLeagueSeasonSlot; place: PlayOrderSlot } {
  const { definition: { competition, ...definition }, ...slot } = row;
  const seasonSlot = toSeasonSlot({ ...slot, definition });
  return { seasonSlot, place: { ...seasonSlot, ...slotPlaceOf({ competition }) } };
}

function slotsInPlayOrder(rows: readonly PlacedSeasonSlotRow[]): SportLeagueSeasonSlot[] {
  return rows.map(placedSeasonSlot).sort((a, b) => compareInPlayOrder(a.place, b.place)).map(({ seasonSlot }) => seasonSlot);
}

const TIER_SET_SEASON_SLOT_SELECT = {
  ...SEASON_SLOT_SELECT,
  definition: {
    select: {
      ...SEASON_SLOT_SELECT.definition.select,
      ...SLOT_PLACE_SELECT,
      templateSlots: { where: { template: { active: true, contestType: { in: SET_READING_CONTEST_TYPES } } }, select: { template: { select: { id: true, coverageMode: true, contestType: true } } } },
    },
  },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotSelect;

type TierSetSeasonSlotRow = Prisma.SportLeagueSeasonCompetitionSlotGetPayload<{ select: typeof TIER_SET_SEASON_SLOT_SELECT }>;

/**
 * Whether a set was built for an event slot (#2226): it was tiered or priced from a profile, which
 * the slot's own columns record, so the read costs no statement of its own.
 */
const BUILT_SET_SELECT = { platformTierProfileId: true, platformPricingProfileId: true } as const satisfies Prisma.SportEventSlotSelect;

/**
 * The events whose FIELD matches a field read looks up (#2227): those with a slot played as a
 * FIELD. A head-to-head event has none, so its read skips the lookup.
 */
function fieldPlayingEventIds(events: readonly Pick<FieldReadEvent, 'sportEventId' | 'playsField'>[]): string[] {
  return events.filter((event) => event.playsField).map((event) => event.sportEventId);
}

/**
 * What a field row is read with (#1163): its participant, its valuations and its standing, for a
 * screen or a score that shows the event's field. Prisma 6 reads each relation with its own
 * statement on one connection, so the whole field is a handful of sequential queries; empty
 * relations return nothing. A row's side results in FIELD Games are read by `readFieldResults`.
 *
 * Don't use for: a team's games or scores, which no field read loads (use the match repository's
 * `findResultsBySportEvent`, once for the event).
 */
const FIELD_ROW_INCLUDE = {
  participant: true,
  // Its valuation in each slot's set, of which the row shows its tier-set slot's (#2044). With each
  // valuation, the standing overrides holding its tier or price by hand (#3287), one more statement
  // for the field.
  valuations: { include: { adminOverrides: { where: { status: { in: [...STANDING_ADMIN_OVERRIDE_STATUSES] } }, select: { id: true, fact: true } } } },
  standing: true,
} satisfies Prisma.SportEventParticipantInclude;

type FieldRow = Prisma.SportEventParticipantGetPayload<{ include: typeof FIELD_ROW_INCLUDE }>;

/**
 * An event as the tier-set rule reads it, to say which slot's set values its field rows: its status
 * and its slots. A read of a whole field reads the event once with its rows under it, never the
 * event again with each row (#3985).
 */
const FIELD_EVENT_SELECT = { id: true, status: true, slots: { select: { id: true, seasonSlot: { select: TIER_SET_SEASON_SLOT_SELECT }, ...BUILT_SET_SELECT } } } as const satisfies Prisma.SportEventSelect;

type FieldEventRow = Prisma.SportEventGetPayload<{ select: typeof FIELD_EVENT_SELECT }>;

/** An event read once with its field's rows under it, in field order. */
const EVENT_FIELD_SELECT = { ...FIELD_EVENT_SELECT, sportEventParticipants: { where: FIELD_ROWS, include: FIELD_ROW_INCLUDE, orderBy: FIELD_ORDER } } satisfies Prisma.SportEventSelect;

/** The event slot whose set values the event's field rows (`chooseTierSetSlot`); undefined for an event covering no slot. */
function tierSetSlotIdOf(event: FieldEventRow): string | undefined {
  return chooseTierSetSlot(inPlayOrder(event.slots), event)?.row.id;
}

/** The event slot played in `seasonSlotId`; undefined when the event covers no such slot. */
function eventSlotIdOf(event: FieldEventRow, seasonSlotId: string): string | undefined {
  return event.slots.find((slot) => slot.seasonSlot.id === seasonSlotId)?.id;
}

/**
 * The rows' side results in their events' FIELD Games (#2008), in one read, by field row and in
 * round order: the row's own side result only, never the whole field's.
 */
async function readFieldResults(db: Db, fieldMatchIds: readonly string[], sportEventParticipantIds: readonly string[]): Promise<Map<string, FieldGameResultView[]>> {
  // Every result of the matches, kept for the rows asked for: the read leads on the match ids.
  return fieldResultsWhere(db, fieldMatchIds, sportEventParticipantIds, { sportEventRoundMatchId: { in: [...fieldMatchIds] } });
}

/** `readFieldResults` for a few named rows of the matches: the database leaves the rest of the field's results out (#4096). */
async function readNamedFieldResults(db: Db, fieldMatchIds: readonly string[], sportEventParticipantIds: readonly string[]): Promise<Map<string, FieldGameResultView[]>> {
  return fieldResultsWhere(db, fieldMatchIds, sportEventParticipantIds, { sportEventRoundMatchId: { in: [...fieldMatchIds] }, side: { sportEventParticipantId: { in: [...sportEventParticipantIds] } } });
}

async function fieldResultsWhere(db: Db, fieldMatchIds: readonly string[], sportEventParticipantIds: readonly string[], where: Prisma.SportEventRoundMatchGameSideResultWhereInput): Promise<Map<string, FieldGameResultView[]>> {
  const byEntry = new Map<string, FieldGameResultView[]>();
  if (fieldMatchIds.length === 0 || sportEventParticipantIds.length === 0) return byEntry;
  const wanted = new Set(sportEventParticipantIds);
  const rows = await db.sportEventRoundMatchGameSideResult.findMany({
    where,
    include: {
      ...GAME_SIDE_RESULTS_INCLUDE.sideResults.include,
      side: { select: { sideNumber: true, sportEventParticipantId: true } },
      game: { select: { status: true, gameNumber: true, completedAt: true, match: { select: { sportEventRoundId: true, sportEventRound: { select: { roundNumber: true } } } } } },
    },
  });
  const roundNumberOf = (row: (typeof rows)[number]): number => row.game.match.sportEventRound.roundNumber;
  const ordered = [...rows].sort((left, right) => roundNumberOf(left) - roundNumberOf(right) || left.game.gameNumber - right.game.gameNumber);
  for (const row of ordered) {
    const entryId = row.side.sportEventParticipantId;
    if (!entryId || !wanted.has(entryId)) continue;
    byEntry.set(entryId, [...(byEntry.get(entryId) ?? []), {
      sportEventRoundId: row.game.match.sportEventRoundId,
      roundNumber: roundNumberOf(row),
      gameStatus: row.game.status,
      gameCompletedAt: row.game.completedAt,
      result: toGameSideResult(row),
      updatedAt: row.updatedAt,
    }]);
  }
  return byEntry;
}

/**
 * A field row, flagged when its participant belongs to `sportLeagueId`, its event's, with its
 * valuation in the set of the event slot `valuingSlotId`, and none when that is undefined.
 */
function toFieldRow(row: FieldRow, sportLeagueId: string, fieldResults: ReadonlyMap<string, FieldGameResultView[]>, seated: ReadonlyMap<string, ReadonlySet<string>>, valuingSlotId: string | undefined): SportEventParticipantView {
  const { participant, valuations, standing, ...entry } = row;
  return {
    entry: toSportEventParticipant(entry),
    participant: mapToSportLeagueParticipant(participant),
    ...valuationWithHandValues(valuations.find((valuation) => valuation.sportEventSlotId === valuingSlotId)),
    standing: standing
      ? {
        id: standing.id,
        sportEventParticipantId: standing.sportEventParticipantId,
        position: standing.position,
        displayPosition: standing.displayPosition,
        status: standing.status,
        asOf: standing.asOf,
        total: standing.total,
        scoreToPar: standing.scoreToPar,
        createdAt: standing.createdAt,
        updatedAt: standing.updatedAt,
      }
      : null,
    fieldResults: fieldResults.get(row.id) ?? [],
    affiliatedWithSportLeague: participant.sportLeagueId === sportLeagueId,
    holdsSeat: seated.get(row.sportEventId)?.has(row.participantId) ?? null,
  };
}

/** The columns scoring reads of a row picked from (`ScoringFieldRow`). */
const SCORING_ROW_SELECT = {
  id: true, sportEventId: true, participantId: true, status: true, seedNumber: true,
  participant: { select: { id: true, name: true } },
  standing: { select: { position: true, status: true, scoreToPar: true, asOf: true } },
} as const satisfies Prisma.SportEventParticipantSelect;

/** What scoring reads of a picked row, with its place as shown and whether it is a player's (`PickedFieldRow`). */
const PICKED_ROW_SELECT = {
  ...SCORING_ROW_SELECT,
  teamSportEventParticipantId: true,
  standing: { select: { ...SCORING_ROW_SELECT.standing.select, displayPosition: true } },
} as const satisfies Prisma.SportEventParticipantSelect;

/** A row as scoring reads it, with its own FIELD results and whether its team holds a Season seat. */
function toScoringRow(
  { participant, standing, seedNumber, ...entry }: Prisma.SportEventParticipantGetPayload<{ select: typeof SCORING_ROW_SELECT }>,
  fieldResults: FieldGameResultView[],
  holdsSeat: boolean | null,
): ScoringFieldRow {
  return { entry: { ...entry, seedNumber: seedNumber ?? undefined }, participant, standing, fieldResults, holdsSeat };
}

/** A field read's seats as the two maps its rows read: each seated event's seeds, and its seated teams. */
function seedsAndSeated(seats: ReadonlyMap<string, EventSeatTeams>) {
  return {
    seatSeeds: new Map([...seats].map(([id, event]) => [id, event.seeds])),
    seated: new Map([...seats].map(([id, event]) => [id, event.seated])),
  };
}

/**
 * A field read's rows with seated events' seeds from their seats, in field order: by event as
 * read, then seed, unseeded last; rows of one seed keep the read's order (by name).
 */
function inSeatSeedOrder<T extends { sportEventId: string; participantId: string; seedNumber: number | null }>(rows: readonly T[], seatSeeds: ReadonlyMap<string, ReadonlyMap<string, number>>): T[] {
  const seeded = rows.map((row) => seededBySeat(row, seatSeeds));
  if (seatSeeds.size === 0) return seeded;
  const eventOrder = new Map<string, number>();
  for (const row of seeded) if (!eventOrder.has(row.sportEventId)) eventOrder.set(row.sportEventId, eventOrder.size);
  const seedRank = (seed: number | null) => seed ?? Number.MAX_SAFE_INTEGER;
  return seeded.sort((a, b) => (eventOrder.get(a.sportEventId) ?? 0) - (eventOrder.get(b.sportEventId) ?? 0)
    || seedRank(a.seedNumber) - seedRank(b.seedNumber));
}

/**
 * The events' field rows (`FIELD_ROWS`), by event in field order, remembered for the request
 * (#2371): a request opening a contest reads its event's field for the knockout check, the tiers
 * and the answer. Every write of a field row forgets them. Events come back in id order.
 */
async function readFieldRows(db: Db, sportEventIds: readonly string[]) {
  const byEvent = await memoizedReadGroups(db, ReadMemoKey.sportEventFieldRows, [...new Set(sportEventIds)], async (ids) => {
    const rows = await db.sportEventParticipant.findMany({ where: { sportEventId: { in: [...ids] }, ...FIELD_ROWS }, orderBy: FIELD_ORDER });
    return new Map(ids.map((id) => [id, rows.filter((row) => row.sportEventId === id)]));
  });
  return [...byEvent.keys()].sort().flatMap((id) => byEvent.get(id) ?? []);
}

export class PrismaSportEventParticipantRepository implements SportEventParticipantRepository {
  constructor(private readonly prisma: Db) {}

  async findById(id: string): Promise<SportEventParticipant | null> {
    const row = await this.prisma.sportEventParticipant.findUnique({ where: { id } });
    return row ? toSportEventParticipant(seededBySeat(row, await readSeatSeeds(this.prisma, [row.sportEventId]))) : null;
  }

  async findSportEventIdOf(id: string): Promise<string | null> {
    const row = await this.prisma.sportEventParticipant.findUnique({ where: { id }, select: { sportEventId: true } });
    return row?.sportEventId ?? null;
  }

  async countByParticipant(participantId: string): Promise<number> {
    return this.prisma.sportEventParticipant.count({ where: { participantId } });
  }

  async findOnField(sportEventId: string, sportEventParticipantId: string): Promise<SportEventParticipant | null> {
    const row = await this.prisma.sportEventParticipant.findUnique({ where: { id: sportEventParticipantId, sportEventId, ...FIELD_ROWS } });
    return row === null ? null : toSportEventParticipant(seededBySeat(row, await readSeatSeeds(this.prisma, [sportEventId])));
  }

  async findFieldRowStatus(sportEventId: string, sportEventParticipantId: string): Promise<SportEventParticipantStatus | null> {
    const row = await this.prisma.sportEventParticipant.findUnique({ where: { id: sportEventParticipantId, sportEventId, ...FIELD_ROWS }, select: { status: true } });
    return row?.status ?? null;
  }

  async findByIds(ids: readonly string[]): Promise<SportEventParticipant[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.sportEventParticipant.findMany({ where: { id: { in: [...ids] } } });
    const seatSeeds = await readSeatSeeds(this.prisma, [...new Set(rows.map((row) => row.sportEventId))]);
    return rows.map((row) => toSportEventParticipant(seededBySeat(row, seatSeeds)));
  }

  async findDrawRows(sportEventId: string): Promise<DrawFieldRow[]> {
    return this.prisma.sportEventParticipant.findMany({ where: { sportEventId, ...FIELD_ROWS }, select: { id: true, participantId: true, status: true } });
  }

  async findBySportEvent(sportEventId: string): Promise<SportEventParticipant[]> {
    const rows = await readFieldRows(this.prisma, [sportEventId]);
    return inSeatSeedOrder(rows, await readSeatSeeds(this.prisma, [sportEventId])).map(toSportEventParticipant);
  }

  async findPlayersBySportEvent(sportEventId: string): Promise<SportEventParticipant[]> {
    return this.findPlayersBySportEvents([sportEventId]);
  }

  async findPlayersBySportEvents(sportEventIds: readonly string[]): Promise<SportEventParticipant[]> {
    if (sportEventIds.length === 0) return [];
    const rows = await this.prisma.sportEventParticipant.findMany({ where: { sportEventId: { in: [...sportEventIds] }, teamSportEventParticipantId: { not: null } } });
    return rows.map(toSportEventParticipant);
  }

  async hasField(sportEventId: string): Promise<boolean> {
    return (await this.prisma.sportEventParticipant.findFirst({ where: { sportEventId }, select: { id: true } })) !== null;
  }

  async isSeated(sportEventId: string): Promise<boolean> {
    // The field read's own seat read, remembered for the request, answers it.
    return (await readSeatSeeds(this.prisma, [sportEventId])).has(sportEventId);
  }

  async findSeatedTeams(sportEventId: string): Promise<ReadonlySet<string> | null> {
    return (await readSeatedTeams(this.prisma, [sportEventId])).get(sportEventId) ?? null;
  }

  async findBySportEvents(sportEventIds: readonly string[]): Promise<SportEventParticipant[]> {
    if (sportEventIds.length === 0) return [];
    const rows = await readFieldRows(this.prisma, sportEventIds);
    return inSeatSeedOrder(rows, await readSeatSeeds(this.prisma, sportEventIds)).map(toSportEventParticipant);
  }

  async findFieldForEvent(event: FieldReadEvent): Promise<SportEventParticipantView[]> {
    return this.valuedField(event, tierSetSlotIdOf);
  }

  async findSlotField(event: FieldReadEvent, seasonSlotId: string): Promise<SportEventParticipantView[]> {
    return this.valuedField(event, (fieldEvent) => eventSlotIdOf(fieldEvent, seasonSlotId));
  }

  /** The event's whole field rows, valued in the set of the slot `valuingSlotOf` names. */
  private async valuedField(event: FieldReadEvent, valuingSlotOf: (fieldEvent: FieldEventRow) => string | undefined): Promise<SportEventParticipantView[]> {
    const fieldMatchIds = await readFieldMatchIds(this.prisma, fieldPlayingEventIds([event]));
    const fieldEvent = await this.prisma.sportEvent.findUnique({ where: { id: event.sportEventId }, select: EVENT_FIELD_SELECT });
    if (fieldEvent === null) return [];
    // The seated teams are the seat seeds' own remembered read: no statement more.
    const [fieldResults, seats] = await Promise.all([
      readFieldResults(this.prisma, fieldMatchIds, fieldEvent.sportEventParticipants.map((row) => row.id)),
      readEventSeats(this.prisma, [event.sportEventId]),
    ]);
    const { seatSeeds, seated } = seedsAndSeated(seats);
    const valuingSlotId = valuingSlotOf(fieldEvent);
    return inSeatSeedOrder(fieldEvent.sportEventParticipants, seatSeeds).map((row) => toFieldRow(row, event.sportLeagueId, fieldResults, seated, valuingSlotId));
  }

  async findPlayerFieldForEvent(event: FieldReadEvent, coveredSeasonSlotIds: readonly string[]): Promise<SportEventParticipantView[]> {
    const fieldEvent = await this.prisma.sportEvent.findUnique({
      where: { id: event.sportEventId },
      select: { ...FIELD_EVENT_SELECT, sportEventParticipants: { where: { teamSportEventParticipantId: { not: null } }, include: FIELD_ROW_INCLUDE } },
    });
    if (fieldEvent === null) return [];
    const rows = fieldEvent.sportEventParticipants;
    // The set the contest picks from: the first covered slot any player row is valued in. A player
    // row is valued only in player sets, so any valuation of it is one.
    const valuedSlotIds = new Set(rows.flatMap((row) => row.valuations.map((valuation) => valuation.sportEventSlotId)));
    const setSlotId = coveredSeasonSlotIds
      .map((seasonSlotId) => eventSlotIdOf(fieldEvent, seasonSlotId))
      .find((slotId) => slotId !== undefined && valuedSlotIds.has(slotId));
    return rows.map((row) => toFieldRow(row, event.sportLeagueId, new Map(), new Map(), setSlotId));
  }

  async findFieldsForEvents(events: readonly FieldReadEvent[]): Promise<SportEventParticipantView[]> {
    if (events.length === 0) return [];
    const sportEventIds = events.map((event) => event.sportEventId);
    const fieldMatchIds = await readFieldMatchIds(this.prisma, fieldPlayingEventIds(events));
    const fieldEvents = new Map((await this.prisma.sportEvent.findMany({ where: { id: { in: sportEventIds } }, select: EVENT_FIELD_SELECT })).map((row) => [row.id, row]));
    const [fieldResults, seats] = await Promise.all([
      readFieldResults(this.prisma, fieldMatchIds, [...fieldEvents.values()].flatMap((fieldEvent) => fieldEvent.sportEventParticipants.map((row) => row.id))),
      readEventSeats(this.prisma, sportEventIds),
    ]);
    const { seatSeeds, seated } = seedsAndSeated(seats);
    return events.flatMap(({ sportEventId, sportLeagueId }) => {
      const fieldEvent = fieldEvents.get(sportEventId);
      if (fieldEvent === undefined) return [];
      const valuingSlotId = tierSetSlotIdOf(fieldEvent);
      return inSeatSeedOrder(fieldEvent.sportEventParticipants, seatSeeds).map((row) => toFieldRow(row, sportLeagueId, fieldResults, seated, valuingSlotId));
    });
  }

  async findScoringFields(events: readonly Pick<FieldReadEvent, 'sportEventId' | 'playsField'>[]): Promise<ScoringFieldRow[]> {
    if (events.length === 0) return [];
    const sportEventIds = events.map((event) => event.sportEventId);
    const [fieldMatchIds, rows, seats] = await Promise.all([
      readFieldMatchIds(this.prisma, fieldPlayingEventIds(events)),
      this.prisma.sportEventParticipant.findMany({ where: { sportEventId: { in: sportEventIds }, ...FIELD_ROWS }, select: SCORING_ROW_SELECT, orderBy: FIELD_ORDER }),
      readEventSeats(this.prisma, sportEventIds),
    ]);
    const fieldResults = await readFieldResults(this.prisma, fieldMatchIds, rows.map((row) => row.id));
    const { seatSeeds, seated } = seedsAndSeated(seats);
    const eventOrder = new Map(sportEventIds.map((sportEventId, index) => [sportEventId, index]));
    const inEventOrder = [...rows].sort((left, right) => (eventOrder.get(left.sportEventId) ?? 0) - (eventOrder.get(right.sportEventId) ?? 0));
    return inSeatSeedOrder(inEventOrder, seatSeeds).map((row) => toScoringRow(row, fieldResults.get(row.id) ?? [], seated.get(row.sportEventId)?.has(row.participantId) ?? null));
  }

  async findScoringPlayers(sportEventId: string): Promise<ScoringFieldRow[]> {
    const rows = await this.prisma.sportEventParticipant.findMany({ where: { sportEventId, teamSportEventParticipantId: { not: null } }, select: SCORING_ROW_SELECT });
    // A player row plays no match of its own and holds no seat: its team does.
    return rows.map((row) => toScoringRow(row, [], null));
  }

  async findPickedRows(event: Pick<FieldReadEvent, 'sportEventId' | 'playsField'>, sportEventParticipantIds: readonly string[]): Promise<PickedFieldRow[]> {
    if (sportEventParticipantIds.length === 0) return [];
    const [fieldMatchIds, rows, seats] = await Promise.all([
      readFieldMatchIds(this.prisma, fieldPlayingEventIds([event])),
      this.prisma.sportEventParticipant.findMany({ where: { id: { in: [...sportEventParticipantIds] }, sportEventId: event.sportEventId }, select: PICKED_ROW_SELECT }),
      readEventSeats(this.prisma, [event.sportEventId]),
    ]);
    const fieldResults = await readNamedFieldResults(this.prisma, fieldMatchIds, rows.map((row) => row.id));
    const { seatSeeds, seated } = seedsAndSeated(seats);
    return rows.map(({ standing, teamSportEventParticipantId, ...row }) => ({
      ...toScoringRow({ ...seededBySeat(row, seatSeeds), standing: null }, fieldResults.get(row.id) ?? [], teamSportEventParticipantId === null ? seated.get(row.sportEventId)?.has(row.participantId) ?? null : null),
      standing,
    }));
  }

  async findHighestStartedRound(sportEventId: string): Promise<number> {
    const { _max } = await this.prisma.sportEventRound.aggregate({
      where: { sportEventId, matches: { some: { ...FIELD_MATCH_WHERE, games: { some: { sideResults: { some: { score: { not: null }, scoreToPar: { not: null } } } } } } } },
      _max: { roundNumber: true },
    });
    return _max.roundNumber ?? 0;
  }

  async findRoundProgress(event: Pick<FieldReadEvent, 'sportEventId' | 'playsField'>): Promise<RoundProgressRow[]> {
    const [fieldMatchIds, rows] = await Promise.all([
      readFieldMatchIds(this.prisma, fieldPlayingEventIds([event])),
      this.prisma.sportEventParticipant.findMany({ where: { sportEventId: event.sportEventId, ...FIELD_ROWS }, select: { id: true, status: true, standing: { select: { status: true } } } }),
    ]);
    const fieldResults = await readFieldResults(this.prisma, fieldMatchIds, rows.map((row) => row.id));
    return rows.map(({ standing, ...entry }) => ({ entry, standing, fieldResults: fieldResults.get(entry.id) ?? [] }));
  }

  async findBracketTeams(sportEventIds: readonly string[]): Promise<BracketTeam[]> {
    if (sportEventIds.length === 0) return [];
    const [rows, seatSeeds] = await Promise.all([
      this.prisma.sportEventParticipant.findMany({
        where: { sportEventId: { in: [...sportEventIds] }, ...FIELD_ROWS },
        select: { id: true, sportEventId: true, participantId: true, status: true, seedNumber: true, participant: { select: { name: true } } },
        orderBy: [{ sportEventId: 'asc' }, ...FIELD_ORDER],
      }),
      readSeatSeeds(this.prisma, sportEventIds),
    ]);
    return inSeatSeedOrder(rows, seatSeeds).map(({ participant, seedNumber, ...row }) => ({ ...row, seedNumber: seedNumber ?? undefined, name: participant.name }));
  }

  async findFieldTeams(sportEventId: string): Promise<FieldTeam[] | null> {
    const event = await this.prisma.sportEvent.findUnique({
      where: { id: sportEventId },
      select: { sportEventParticipants: { where: FIELD_ROWS, select: { id: true, participant: { select: { id: true, name: true, shortName: true } } }, orderBy: { participant: { name: 'asc' } } } },
    });
    return event === null ? null : event.sportEventParticipants.map(({ participant, ...row }) => ({ ...row, participant: { ...participant, shortName: participant.shortName ?? undefined } }));
  }

  async findFieldRow(event: FieldReadEvent, sportEventParticipantId: string): Promise<SportEventParticipantView | null> {
    const fieldMatchIds = await readFieldMatchIds(this.prisma, fieldPlayingEventIds([event]));
    const found = await this.prisma.sportEventParticipant.findUnique({
      where: { id: sportEventParticipantId, sportEventId: event.sportEventId, ...FIELD_ROWS },
      include: { ...FIELD_ROW_INCLUDE, sportEvent: { select: FIELD_EVENT_SELECT } },
    });
    if (found === null) return null;
    const { sportEvent, ...row } = found;
    const [fieldResults, seats] = await Promise.all([
      readFieldResults(this.prisma, fieldMatchIds, [row.id]),
      readEventSeats(this.prisma, [event.sportEventId]),
    ]);
    const { seatSeeds, seated } = seedsAndSeated(seats);
    return toFieldRow(seededBySeat(row, seatSeeds), event.sportLeagueId, fieldResults, seated, tierSetSlotIdOf(sportEvent));
  }

  async findPickSheetRows({ sportEventId, setKind, sportEventSlotId, ids }: PickSheetRowsQuery): Promise<PickSheetFieldRow[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.sportEventParticipant.findMany({
      relationLoadStrategy: 'join',
      // The set's own rows: an event's player rows for a PLAYER set, its team rows otherwise.
      where: { id: { in: [...ids] }, sportEventId, ...(setKind === TierSetKind.PLAYER ? { teamSportEventParticipantId: { not: null } } : FIELD_ROWS) },
      select: {
        id: true,
        participantId: true,
        status: true,
        // A row has at most one valuation per slot and set kind; with no slot there is none to read.
        valuations: {
          where: { sportEventSlotId: sportEventSlotId ?? { in: [] }, setKind },
          select: { sportEventSlotTierId: true, price: true },
          take: 1,
        },
      },
    });
    return rows.map((row) => {
      const valuation = row.valuations.at(0);
      return {
        id: row.id,
        participantId: row.participantId,
        status: row.status,
        valuation: valuation === undefined ? null : {
          sportEventSlotTierId: valuation.sportEventSlotTierId,
          price: valuation.price === null ? null : Number(valuation.price),
        },
      };
    });
  }

  async findCheapestOpenRows({ sportEventId, setKind, sportEventSlotId, excludingIds, limit }: CheapestOpenRowsQuery): Promise<PickSheetFieldRow[]> {
    if (sportEventSlotId === null || limit <= 0) return [];
    const valuations = await this.prisma.sportEventSlotParticipantValuation.findMany({
      relationLoadStrategy: 'join',
      where: {
        sportEventSlotId,
        setKind,
        price: { not: null },
        // The set's own rows: an event's player rows for a PLAYER set, its team rows otherwise.
        sportEventParticipant: { sportEventId, status: IN_FIELD_STATUS, id: { notIn: [...excludingIds] }, ...(setKind === TierSetKind.PLAYER ? { teamSportEventParticipantId: { not: null } } : FIELD_ROWS) },
      },
      orderBy: [{ price: 'asc' }, { sportEventParticipantId: 'asc' }],
      take: limit,
      select: { sportEventSlotTierId: true, price: true, sportEventParticipant: { select: { id: true, participantId: true, status: true } } },
    });
    return valuations.map((valuation) => ({
      id: valuation.sportEventParticipant.id,
      participantId: valuation.sportEventParticipant.participantId,
      status: valuation.sportEventParticipant.status,
      valuation: { sportEventSlotTierId: valuation.sportEventSlotTierId, price: valuation.price === null ? null : Number(valuation.price) },
    }));
  }

  async countDistinctParticipants(sportEventIds: readonly string[]): Promise<number> {
    const rows = await this.prisma.sportEventParticipant.findMany({
      where: { sportEventId: { in: [...sportEventIds] }, ...FIELD_ROWS },
      distinct: ['participantId'],
      select: { participantId: true },
    });
    return rows.length;
  }

  async createMany(sportEventId: string, rows: readonly SportEventParticipantCreate[], jobs: readonly BackgroundJobRequest[] = []): Promise<void> {
    const create = createFieldRows(this.prisma, rows.map((row) => ({ sportEventId, participantId: row.participantId })));
    await forgettingFieldRows(async () => {
      await (jobs.length === 0 ? create : this.prisma.$transaction([create, backgroundJobsInsert(this.prisma, jobs)]));
    });
  }

  /**
   * One save of the field grid (#1252): rows given the same change share one update, and every
   * manual price is written with the valuations' fixed-count rewrite. A row whose patch is empty
   * writes nothing.
   */
  async updateMany(write: SportEventParticipantFieldUpdates, jobs: readonly BackgroundJobRequest[] = []): Promise<void> {
    // Either kind of save's rows, read alike: a save with no source holds no fact to write.
    const entries: readonly SportEventParticipantFieldUpdate[] = write.entries;
    const { enterableFacts } = write;
    const idsByPatch = new Map<string, { data: ReturnType<typeof fieldPatch>; ids: string[] }>();
    for (const entry of entries) {
      const data = fieldPatch(entry.updates);
      if (Object.keys(data).length === 0) continue;
      const key = JSON.stringify(data);
      const group = idsByPatch.get(key) ?? { data, ids: [] };
      group.ids.push(entry.id);
      idsByPatch.set(key, group);
    }
    // A row's price and tier move land in the one valuation write, so the save stands or falls whole.
    const valuations: ValuationChange[] = entries.flatMap(({ id, valuation }) => (valuation === undefined
      || (valuation.price === undefined && valuation.tier === undefined)
      ? []
      : [{
        ...valuedRow(valuation.slot, id),
        // A hand price or tier writes no source: the calculation's basis stays, and the hand value is its override (#3287).
        ...(valuation.price === undefined ? {} : { price: valuation.price }),
        ...(valuation.tier === undefined ? {} : valuation.tier),
      }]));
    await forgettingFieldRows(() => this.prisma.$transaction(async (tx) => {
      const groups = [...idsByPatch.values()];
      // One updateMany per distinct patch; rows given the same values share one (waits on #2836).
      const results = await Promise.all(groups.map(({ data, ids }) => updateFieldRowsWhere(tx, { id: { in: ids } }, data)));
      // An update of a missing row fails, as one update per row would, so none of the save stands.
      if (results.some((result, index) => result.count !== new Set(itemAt(groups, index, 'patch group').ids).size)) {
        throw new Error('A field row to update does not exist.');
      }
      await rewriteValuations(tx, valuations);
      // A hand write meets no override here: the entry's own override is opened by the service in the same unit of work.
      if (enterableFacts !== null) await applyAdminOverrideSyncEffects(tx, enterableFacts.overrideEffects, enterableFacts.at);
      await insertBackgroundJobs(tx, jobs);
    }));
  }

  async delete(id: string, jobs: readonly BackgroundJobRequest[] = []): Promise<void> {
    const own = { sportEventParticipantId: id };
    const entry = await this.prisma.sportEventParticipant.findUnique({ where: { id }, select: { sportEventId: true } });
    const fieldMatchIds = entry ? await readFieldMatchIds(this.prisma, [entry.sportEventId]) : [];
    await forgettingFieldRows(() => this.prisma.$transaction([
      // Its overrides first (#3499), and those of its tiers and prices (#3287): their keys refuse a delete that leaves them.
      this.prisma.adminOverride.deleteMany({ where: { sportEventParticipantId: id } }),
      ...(entry ? [this.prisma.adminOverride.deleteMany({ where: { valuation: { sportEventId: entry.sportEventId, sportEventParticipantId: id } } })] : []),
      // Then the overrides of its round results in the event's FIELD matches (#3284): a golfer's
      // round an admin entered; the side result's key refuses the cascade below while one stands.
      this.prisma.adminOverride.deleteMany({ where: { sideResult: { sportEventRoundMatchId: { in: fieldMatchIds }, side: own } } }),
      // Its sides in the event's FIELD matches (a race, a golf round), with their results; a head-to-head side still holds it.
      this.prisma.sportEventRoundMatchSide.deleteMany({ where: { ...own, sportEventRoundMatchId: { in: fieldMatchIds } } }),
      this.prisma.sportEventParticipantStanding.deleteMany({ where: own }),
      // The row's valuations in every slot's set go with it by their foreign key's cascade, which
      // finds them through the (event, field row) index (#2044).
      this.prisma.sportEventParticipant.delete({ where: { id } }),
      ...(jobs.length > 0 ? [backgroundJobsInsert(this.prisma, jobs)] : []),
    ]));
  }

  async deleteMany(ids: readonly string[], jobs: readonly BackgroundJobRequest[] = []): Promise<void> {
    if (ids.length === 0) return;
    const own = { sportEventParticipantId: { in: [...ids] } };
    const entries = await this.prisma.sportEventParticipant.findMany({ where: { id: { in: [...ids] } }, select: { sportEventId: true } });
    const fieldMatchIds = await readFieldMatchIds(this.prisma, [...new Set(entries.map((entry) => entry.sportEventId))]);
    await forgettingFieldRows(() => this.prisma.$transaction([
      // As `delete`: their overrides first, then their round results' overrides and their sides in FIELD matches; a head-to-head side still holds a row.
      this.prisma.adminOverride.deleteMany({ where: { sportEventParticipantId: { in: [...ids] } } }),
      // By the valuations' (event, field row) index: the rows' events are read above.
      this.prisma.adminOverride.deleteMany({ where: { valuation: { sportEventId: { in: [...new Set(entries.map((entry) => entry.sportEventId))] }, sportEventParticipantId: { in: [...ids] } } } }),
      this.prisma.adminOverride.deleteMany({ where: { sideResult: { sportEventRoundMatchId: { in: fieldMatchIds }, side: own } } }),
      this.prisma.sportEventRoundMatchSide.deleteMany({ where: { ...own, sportEventRoundMatchId: { in: fieldMatchIds } } }),
      this.prisma.sportEventParticipantStanding.deleteMany({ where: own }),
      this.prisma.sportEventParticipant.deleteMany({ where: { id: { in: [...ids] } } }),
      ...(jobs.length > 0 ? [backgroundJobsInsert(this.prisma, jobs)] : []),
    ]));
  }

  async countPicks(id: string): Promise<number> {
    return this.prisma.contestEntryPick.count({ where: { sportEventParticipantId: id } });
  }

  async findPicked(ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.contestEntryPick.findMany({ where: { sportEventParticipantId: { in: [...ids] } }, distinct: ['sportEventParticipantId'], select: { sportEventParticipantId: true } });
    return rows.map((row) => row.sportEventParticipantId);
  }

  async findTeamRows(sportEventId: string): Promise<FedFieldRow[]> {
    const rows = await this.prisma.sportEventParticipant.findMany({ where: { sportEventId, ...FIELD_ROWS }, select: FED_FIELD_ROW_SELECT });
    return rows.map(toFedFieldRow);
  }

  async findTeamRowsWithFeedIds(sportEventId: string, providerCode: ProviderCode): Promise<FedFieldRow[]> {
    const rows = await this.prisma.sportEventParticipant.findMany({
      // The team rows: a player row (#2025) is the player sync's, never a team the feed left out.
      where: { sportEventId, ...FIELD_ROWS },
      select: { ...FED_FIELD_ROW_SELECT, participant: { select: { name: true, providerMappings: { where: { provider: { code: providerCode } }, select: { externalId: true }, take: 1 } } } },
    });
    return rows.map(({ participant, ...row }) => ({
      ...toFedFieldRow(row),
      team: { name: participant.name, externalId: participant.providerMappings.at(0)?.externalId ?? null },
    }));
  }

  async findRowsOfParticipants(sportEventId: string, participantIds: readonly string[]): Promise<FedFieldRow[]> {
    if (participantIds.length === 0) return [];
    const rows = await this.prisma.sportEventParticipant.findMany({ where: { sportEventId, participantId: { in: [...participantIds] } }, select: FED_FIELD_ROW_SELECT });
    return rows.map(toFedFieldRow);
  }

  /**
   * A field row's status is the feed's, whatever it was: a row the feed no longer lists is
   * WITHDRAWN and a listed one takes the feed's status (`SPORT_EVENT_PARTICIPANT_STATUS_MOVES` is
   * any to any). The rows are written by their owner, `sport-event-participant-status`.
   */
  async writeFedField(write: FedFieldWrite, jobs: readonly BackgroundJobRequest[]): Promise<Map<string, string>> {
    const { sportEventId } = write;
    if (write.created.length === 0 && write.updated.length === 0 && write.withdrawn.length === 0) {
      // No row changed, but the feed may still have met an override: held a value out, or agreed with one.
      await applyAdminOverrideSyncEffects(this.prisma, write.enterableFacts.overrideEffects, write.enterableFacts.at);
      await insertBackgroundJobs(this.prisma, jobs);
      return new Map();
    }
    return forgettingFieldRows(async () => {
      const created = write.created.length === 0 ? [] : await createFieldRowsAndReturn(
        this.prisma,
        write.created.map(({ participantId, values }) => ({ sportEventId, participantId, ...values })),
        { id: true, participantId: true },
      );
      for (const { id, values } of write.updated) {
        // The changed rows of one event's field, each row its own value (waits on #2835).
        await updateFieldRow(this.prisma, id, values);
      }
      if (write.withdrawn.length > 0) {
        await updateFieldRowsWhere(this.prisma, { id: { in: [...write.withdrawn] } }, { status: SportEventParticipantStatus.WITHDRAWN });
      }
      // What the feed's values did to the standing overrides of the rows it reached (#3286), in the caller's unit of work.
      await applyAdminOverrideSyncEffects(this.prisma, write.enterableFacts.overrideEffects, write.enterableFacts.at);
      await insertBackgroundJobs(this.prisma, jobs);
      return new Map(created.map((row) => [row.participantId, row.id]));
    });
  }

  async findRowLinks(sportEventId: string): Promise<FieldRowLink[]> {
    return this.prisma.sportEventParticipant.findMany({
      where: { sportEventId },
      select: { id: true, participantId: true, status: true, teamSportEventParticipantId: true },
    });
  }

  /**
   * A player row's status follows the feed's team lists, whatever it was: a listed player is ACTIVE
   * on their team and an unlisted one WITHDRAWN (`SPORT_EVENT_PARTICIPANT_STATUS_MOVES` is any to
   * any). The rows are written by their owner, `sport-event-participant-status`.
   */
  async writePlayerRows(write: PlayerRowsWrite, jobs: readonly BackgroundJobRequest[]): Promise<void> {
    const { sportEventId } = write;
    await forgettingFieldRows(async () => {
      if (write.created.length > 0) {
        await createFieldRows(this.prisma, write.created.map(({ participantId, teamSportEventParticipantId }) => ({ sportEventId, participantId, teamSportEventParticipantId })));
      }
      for (const { teamSportEventParticipantId, ids } of write.moved) {
        // One statement per team row gaining players (waits on #2835).
        await updateFieldRowsWhere(this.prisma, { id: { in: [...ids] } }, { teamSportEventParticipantId, status: SportEventParticipantStatus.ACTIVE });
      }
      if (write.withdrawn.length > 0) {
        await updateFieldRowsWhere(this.prisma, { id: { in: [...write.withdrawn] } }, { status: SportEventParticipantStatus.WITHDRAWN });
      }
      await insertBackgroundJobs(this.prisma, jobs);
    });
  }
}

/**
 * What the choice of the set a contest picks from reads of an event slot (#3988): its Season slot,
 * for play order and the templates that list it, and what the set was last priced with.
 */
const PICK_SET_SLOT_SELECT = {
  id: true,
  sportEventId: true,
  salaryCap: true,
  pricingUnit: true,
  topSharePercent: true,
  floorSharePercent: true,
  steepness: true,
  seasonSlot: { select: TIER_SET_SEASON_SLOT_SELECT },
  // The tier-set rule keeps a released event's built slot (#2248): it reads the event's status.
  sportEvent: { select: { status: true } },
  ...BUILT_SET_SELECT,
} as const satisfies Prisma.SportEventSlotSelect;

type PickSetSlotRow = Prisma.SportEventSlotGetPayload<{ select: typeof PICK_SET_SLOT_SELECT }>;

/** What an event slot's team tier set reads of the slot (#2044): as a contest's choice reads it, and what the set was last tiered with. */
const TIER_SLOT_SELECT = {
  ...PICK_SET_SLOT_SELECT,
  tierSize: true,
  tierSpread: true,
  platformTierProfile: { include: TIER_PROFILE_INCLUDE },
} as const satisfies Prisma.SportEventSlotSelect;

/**
 * One event's slots in play order (`compareInPlayOrder`), each with its Season slot, the active
 * tiered or budget templates of its league that list it, and whether a set was built for it (#2226): what
 * `chooseTierSetSlots` picks the slots holding a tier set from, and `chooseTierSetSlot` the event's
 * tier-set slot (#2044).
 */
function inPlayOrder<Row extends { seasonSlot: TierSetSeasonSlotRow; platformTierProfileId: string | null; platformPricingProfileId: string | null }>(rows: readonly Row[]): Array<{ row: Row; seasonSlot: SportLeagueSeasonSlot; tierSetTemplates: TierSetTemplateListing[]; playerSetTemplates: TierSetTemplateListing[]; storesSet: boolean }> {
  const listingsOf = (templateSlots: TierSetSeasonSlotRow['definition']['templateSlots'], kind: TierSetKind) => templateSlots
    .filter(({ template }) => tierSetContestTypes(kind).includes(template.contestType))
    .map(({ template }) => ({ templateId: template.id, coverageMode: template.coverageMode }));
  return rows
    .map((row) => {
      const { definition: { templateSlots, ...definition }, ...seasonSlot } = row.seasonSlot;
      const placed = placedSeasonSlot({ ...seasonSlot, definition });
      return { place: placed.place, entry: {
        row,
        seasonSlot: placed.seasonSlot,
        tierSetTemplates: listingsOf(templateSlots, TierSetKind.FIELD),
        playerSetTemplates: listingsOf(templateSlots, TierSetKind.PLAYER),
        storesSet: row.platformTierProfileId !== null || row.platformPricingProfileId !== null,
      } };
    })
    .sort((a, b) => compareInPlayOrder(a.place, b.place))
    .map(({ entry }) => entry);
}

/**
 * Each event's slots in play order, each with the sets it holds (`chooseTierSetSlots`,
 * `chooseTierSetSlot`, `choosePlayerSetSlots`) and its pricing: the one place the rule is asked for
 * an event's slot rows, however deep they were read. An event with no row has an empty list.
 */
function pickSetSlotsOf<Row extends PickSetSlotRow>(sportEventIds: readonly string[], rows: readonly Row[]): Array<{ id: string; slots: Array<{ row: Row; seasonSlot: SportLeagueSeasonSlot; pickSet: SportEventPickSetSlot }> }> {
  return sportEventIds.map((id) => {
    const eventRows = rows.filter((row) => row.sportEventId === id);
    const ordered = inPlayOrder(eventRows);
    // Every slot row carries its one event's status; an event covering no slot has none to choose.
    const event = eventRows.at(0)?.sportEvent;
    const holding = event === undefined ? [] : chooseTierSetSlots(ordered, event);
    const tierSetSlot = event === undefined ? undefined : chooseTierSetSlot(ordered, event);
    const holdingPlayers = choosePlayerSetSlots(ordered);
    return { id, slots: ordered.map((slot) => ({
      row: slot.row,
      seasonSlot: slot.seasonSlot,
      pickSet: {
        id: slot.row.id,
        sportEventId: slot.row.sportEventId,
        seasonSlotId: slot.seasonSlot.id,
        slotDefinitionId: slot.seasonSlot.slotDefinitionId,
        holdsTierSet: holding.includes(slot),
        isTierSetSlot: slot === tierSetSlot,
        holdsPlayerSet: holdingPlayers.includes(slot),
        pricing: toSlotPricing(slot.row),
      },
    })) };
  });
}

/** The values a slot's set was priced with; the database check sets all six columns together. */
function toSlotPricing(row: PickSetSlotRow): SlotPricing | null {
  const { platformPricingProfileId, salaryCap, pricingUnit, topSharePercent, floorSharePercent, steepness } = row;
  if (platformPricingProfileId === null) return null;
  if (salaryCap === null || pricingUnit === null || topSharePercent === null || floorSharePercent === null || steepness === null) {
    throw new Error(`Event slot ${row.id} names a pricing profile without the values it was priced with.`);
  }
  return {
    platformPricingProfileId,
    salaryCap,
    unit: pricingUnit,
    topSharePercent,
    floorSharePercent,
    steepness,
  };
}

/** Slots read per event, by event, for each id asked about (empty where none). */
function slotsByEventId<Slot>(sportEventIds: readonly string[], events: ReadonlyArray<{ id: string; slots: Slot[] }>): Map<string, Slot[]> {
  const slotsByEvent = new Map(sportEventIds.map((id): [string, Slot[]] => [id, []]));
  for (const { id, slots } of events) slotsByEvent.set(id, slots);
  return slotsByEvent;
}

export class PrismaSportEventSlotTierRepository implements SportEventSlotTierRepository {
  constructor(private readonly prisma: Db) {}

  async findTierSlots(sportEventIds: readonly string[]): Promise<Map<string, SportEventTierSlot[]>> {
    if (sportEventIds.length === 0) return new Map();
    // Read once per request (#2044): contest setup, opening and the reply each ask for the same
    // events' tier slots. A write to an event or its slots forgets them with the event.
    const events = await memoizedReadMany(this.prisma, ReadMemoKey.sportEventTierSlots, sportEventIds, async (missing) => {
      const rows = await this.prisma.sportEventSlot.findMany({
        where: { sportEventId: { in: [...missing] } },
        select: TIER_SLOT_SELECT,
      });
      return pickSetSlotsOf(missing, rows).map(({ id, slots }) => ({ id, slots: slots.map(({ row, seasonSlot, pickSet }): SportEventTierSlot => ({
        ...pickSet,
        seasonSlotStatus: seasonSlot.status,
        locksAt: seasonSlot.locksAt,
        tierLayout: row.platformTierProfile === null ? null : slotTierLayoutOf(toPlatformTierProfile(row.platformTierProfile), row.tierSize, row.tierSpread),
      })) }));
    });
    return slotsByEventId(sportEventIds, events);
  }

  async findPickSetSlots(sportEventIds: readonly string[]): Promise<Map<string, SportEventPickSetSlot[]>> {
    if (sportEventIds.length === 0) return new Map();
    // Read once per request, as the tier slots are: a contest's cap, tiers and prices each choose from them.
    const events = await memoizedReadMany(this.prisma, ReadMemoKey.sportEventPickSetSlots, sportEventIds, async (missing) => {
      const rows = await this.prisma.sportEventSlot.findMany({
        where: { sportEventId: { in: [...missing] } },
        select: PICK_SET_SLOT_SELECT,
      });
      return pickSetSlotsOf(missing, rows).map(({ id, slots }) => ({ id, slots: slots.map(({ pickSet }) => pickSet) }));
    });
    return slotsByEventId(sportEventIds, events);
  }

  async findSlotId(sportEventId: string, seasonSlotId: string): Promise<string | null> {
    // A Season slot belongs to at most one event slot (its unique key), so there is one row or none.
    const slot = await this.prisma.sportEventSlot.findFirst({ where: { sportEventId, sportLeagueSeasonCompetitionSlotId: seasonSlotId }, select: { id: true } });
    return slot?.id ?? null;
  }

  async findBySlot(sportEventSlotId: string, setKind: TierSetKind): Promise<SportEventSlotTier[]> {
    const rows = await this.prisma.sportEventSlotTier.findMany({ where: { sportEventSlotId, setKind }, orderBy: { tierNumber: 'asc' } });
    return rows.map(toTier);
  }

  async findByKeys(sportEventSlotId: string, setKind: TierSetKind, tierKeys: readonly string[]): Promise<SportEventSlotTier[]> {
    if (tierKeys.length === 0) return [];
    const rows = await this.prisma.sportEventSlotTier.findMany({ where: { sportEventSlotId, setKind, tierKey: { in: [...tierKeys] } }, orderBy: { tierNumber: 'asc' } });
    return rows.map(toTier);
  }

  async findBySlots(sportEventSlotIds: readonly string[], setKind: TierSetKind): Promise<SportEventSlotTier[]> {
    if (sportEventSlotIds.length === 0) return [];
    // Read once per request: a contest's rules check and its reply both ask for the same slots'
    // tiers. A write to a slot's tiers forgets them.
    const slots = await memoizedReadMany(this.prisma, SLOT_TIERS_MEMO_KEY[setKind], sportEventSlotIds, async (missing) => {
      const rows = await this.prisma.sportEventSlotTier.findMany({
        where: { sportEventSlotId: { in: [...missing] }, setKind },
        orderBy: [{ sportEventSlotId: 'asc' }, { tierNumber: 'asc' }],
      });
      return missing.map((id) => ({ id, tiers: rows.filter((row) => row.sportEventSlotId === id).map(toTier) }));
    });
    return slots.flatMap((slot) => slot.tiers);
  }

  async createMany(tiers: readonly SportEventSlotTierCreate[]): Promise<void> {
    if (tiers.length === 0) return;
    await forgettingReads(ReadMemoKey.sportEventSlotTiers, () => this.prisma.sportEventSlotTier.createMany({
      data: tiers.map((tier) => ({ sportEventSlotId: tier.sportEventSlotId, ...tierColumns(tier) })),
    }));
  }

  async replace(sportEventSlotId: string, tiers: readonly SportEventSlotTierDefinition[]): Promise<void> {
    const keep = new Set(tiers.map((tier) => tier.tierKey));
    await forgettingReads(ReadMemoKey.sportEventSlotTiers, () => this.prisma.$transaction(async (tx) => {
      const existing = await tx.sportEventSlotTier.findMany({ where: { sportEventSlotId, ...FIELD_SET } });
      const existingByKey = new Map(existing.map((tier) => [tier.tierKey, tier]));
      const removed = existing.filter((tier) => !keep.has(tier.tierKey));
      const changed = tiers.flatMap((tier) => {
        const before = existingByKey.get(tier.tierKey);
        return before && before.tierNumber !== tier.tierNumber ? [{ id: before.id, tier }] : [];
      });
      const added = tiers.filter((tier) => !existingByKey.has(tier.tierKey));
      // Park every number that moves or goes away below zero in one statement first (tier numbers
      // start at 1), so two tiers swapping numbers, or a new tier taking a removed one's, never
      // collide on the (sportEventSlotId, tierNumber) unique index.
      const parkedIds = [...changed.map(({ id }) => id), ...removed.map((tier) => tier.id)];
      if (parkedIds.length > 0) {
        await tx.sportEventSlotTier.updateMany({ where: { id: { in: parkedIds } }, data: { tierNumber: { multiply: -1 } } });
      }
      // Each changed tier takes its own number, so these stay one statement apiece;
      // valuations point at a tier, so a tier cannot be deleted and inserted again instead.
      for (const { id, tier } of changed) {
        // poolmaster-allow-query-in-loop: only the tiers whose number changed, of a set's handful
        await tx.sportEventSlotTier.update({ where: { id }, data: { tierNumber: tier.tierNumber } });
      }
      if (added.length > 0) {
        await tx.sportEventSlotTier.createMany({ data: added.map((tier) => ({ sportEventSlotId, ...tierColumns(tier) })) });
      }
      if (removed.length === 0) {
        return;
      }
      const removedIds = removed.map((tier) => tier.id);
      // A valuation left with no tier loses its source too: a tierless row with a source is one
      // auto-tiering placed beyond a capped last tier (#1844), which release doesn't wait on.
      await tx.sportEventSlotParticipantValuation.updateMany({
        where: { sportEventSlotTierId: { in: removedIds } },
        data: { sportEventSlotTierId: null, tierOrderIndex: null, tierAssignedSource: null },
      });
      await tx.sportEventSlotTier.deleteMany({ where: { id: { in: removedIds } } });
    }));
  }

  async countSlotsNamingTierProfile(platformTierProfileId: string): Promise<number> {
    return this.prisma.sportEventSlot.count({ where: { platformTierProfileId } });
  }

  async countValuations(sportEventSlotIds: readonly string[], setKinds: readonly TierSetKind[]): Promise<TierPlacementCount[]> {
    if (sportEventSlotIds.length === 0 || setKinds.length === 0) return [];
    const groups = await this.prisma.sportEventSlotParticipantValuation.groupBy({
      by: ['sportEventSlotId', 'setKind', 'sportEventSlotTierId'],
      // A tier's golfers are its rows still in the field (#3708): a row out of it keeps its place, uncounted.
      where: { sportEventSlotId: { in: [...sportEventSlotIds] }, setKind: { in: [...setKinds] }, sportEventSlotTierId: { not: null }, sportEventParticipant: { status: IN_FIELD_STATUS } },
      _count: { _all: true },
    });
    return groups.flatMap((group) => (group.sportEventSlotTierId === null
      ? []
      : [{ sportEventSlotId: group.sportEventSlotId, setKind: group.setKind, sportEventSlotTierId: group.sportEventSlotTierId, count: group._count._all }]));
  }

}

export class PrismaSportEventSlotParticipantValuationRepository implements SportEventSlotParticipantValuationRepository {
  constructor(private readonly prisma: Db) {}

  async countSlotsNamingPricingProfile(platformPricingProfileId: string): Promise<number> {
    return this.prisma.sportEventSlot.count({ where: { platformPricingProfileId } });
  }

  async findBySlot(sportEventSlotId: string, setKind: TierSetKind): Promise<SportEventSlotParticipantValuation[]> {
    return this.findBySlots([sportEventSlotId], setKind);
  }

  async findBySlots(sportEventSlotIds: readonly string[], setKind: TierSetKind): Promise<SportEventSlotParticipantValuation[]> {
    if (sportEventSlotIds.length === 0) return [];
    const rows = await this.prisma.sportEventSlotParticipantValuation.findMany({
      where: { sportEventSlotId: { in: [...sportEventSlotIds] }, setKind },
      orderBy: [{ tier: { tierNumber: 'asc' } }, { tierOrderIndex: 'asc' }],
    });
    return rows.map(toValuation);
  }

  async findLastPlaces(sportEventSlotTierIds: readonly string[], exceptRowIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    if (sportEventSlotTierIds.length === 0) return new Map();
    const tiers = await this.prisma.sportEventSlotParticipantValuation.groupBy({
      by: ['sportEventSlotTierId'],
      where: { sportEventSlotTierId: { in: [...sportEventSlotTierIds] }, sportEventParticipantId: { notIn: [...exceptRowIds] } },
      _max: { tierOrderIndex: true },
      orderBy: { sportEventSlotTierId: 'asc' },
    });
    return new Map(tiers.flatMap(({ sportEventSlotTierId, _max: { tierOrderIndex } }) => (sportEventSlotTierId === null || tierOrderIndex === null ? [] : [[sportEventSlotTierId, tierOrderIndex] as const])));
  }

  async findSeasonPoolSets(sportEventSlotIds: readonly string[]): Promise<Map<string, SeasonPoolSet>> {
    if (sportEventSlotIds.length === 0) return new Map();
    const slotIds = [...sportEventSlotIds];
    const inSets = { sportEventSlotId: { in: slotIds }, setKind: TierSetKind.FIELD };
    const valuationSelect = { sportEventSlotId: true, sportEventSlotTierId: true, price: true } as const;
    // Each slot's Season's teams, each with its field rows' team-set valuations in the slots asked
    // for, and the slot's own valued rows by team: one joined statement. A team with no valued row
    // in a slot is answered there as holding neither.
    const slots = await this.prisma.sportEventSlot.findMany({
      where: { id: { in: slotIds } },
      select: {
        id: true,
        valuations: { where: { setKind: TierSetKind.FIELD }, select: { ...valuationSelect, sportEventParticipant: { select: { participantId: true } } } },
        sportEvent: { select: { sportLeagueSeason: { select: { teams: { select: {
          participantId: true,
          team: { select: { sportEventParticipants: {
            where: { valuations: { some: inSets } },
            select: { valuations: { where: inSets, select: valuationSelect } },
          } } },
        } } } } } },
      },
      relationLoadStrategy: 'join',
    });
    type Value = { sportEventSlotTierId: string | null; price: unknown };
    const valueOf = (participantId: string, values: readonly Value[]) => ({
      participantId,
      tiered: values.some((valuation) => valuation.sportEventSlotTierId !== null),
      priced: values.some((valuation) => valuation.price !== null),
    });
    return new Map(slots.map((slot) => [slot.id, {
      seasonTeams: slot.sportEvent.sportLeagueSeason.teams.map((team) => valueOf(
        team.participantId,
        team.team.sportEventParticipants.flatMap((row) => row.valuations).filter((valuation) => valuation.sportEventSlotId === slot.id),
      )),
      rows: slot.valuations.map((valuation) => valueOf(valuation.sportEventParticipant.participantId, [valuation])),
    }]));
  }

  async findTierKeysAndPrices(valuationIds: readonly string[]): Promise<ValuationTierKeyAndPrice[]> {
    if (valuationIds.length === 0) return [];
    const rows = await this.prisma.sportEventSlotParticipantValuation.findMany({
      where: { id: { in: [...valuationIds] } },
      select: { id: true, price: true, tier: { select: { tierKey: true } } },
      relationLoadStrategy: 'join',
    });
    return rows.map((row) => ({ id: row.id, tierKey: row.tier?.tierKey ?? null, price: row.price === null ? null : Number(row.price) }));
  }

  async findOfRows(sportEventSlotId: string, setKind: TierSetKind, sportEventParticipantIds: readonly string[]): Promise<RowValuation[]> {
    if (sportEventParticipantIds.length === 0) return [];
    const rows = await this.prisma.sportEventSlotParticipantValuation.findMany({
      where: { sportEventSlotId, setKind, sportEventParticipantId: { in: [...sportEventParticipantIds] } },
      select: { id: true, sportEventParticipantId: true, price: true, tier: { select: { tierKey: true } } },
      relationLoadStrategy: 'join',
    });
    return rows.map(({ id, sportEventParticipantId, price, tier }) => ({ id, sportEventParticipantId, tierKey: tier?.tierKey ?? null, price: price === null ? null : Number(price) }));
  }

  async findPickValuesOfRows(sportEventSlotId: string, setKind: TierSetKind, sportEventParticipantIds: readonly string[]): Promise<PickedRowValue[]> {
    if (sportEventParticipantIds.length === 0) return [];
    const rows = await this.prisma.sportEventSlotParticipantValuation.findMany({
      where: { sportEventSlotId, setKind, sportEventParticipantId: { in: [...sportEventParticipantIds] } },
      select: { sportEventParticipantId: true, price: true, tier: { select: { tierNumber: true } } },
      relationLoadStrategy: 'join',
    });
    return rows.map(({ sportEventParticipantId, price, tier }) => ({ sportEventParticipantId, tierNumber: tier?.tierNumber ?? null, price: price === null ? null : Number(price) }));
  }

  async findIdsOfRows(sportEventSlotId: string, setKind: TierSetKind, sportEventParticipantIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (sportEventParticipantIds.length === 0) return new Map();
    const rows = await this.prisma.sportEventSlotParticipantValuation.findMany({
      where: { sportEventSlotId, setKind, sportEventParticipantId: { in: [...sportEventParticipantIds] } },
      select: { id: true, sportEventParticipantId: true },
    });
    return new Map(rows.map((row) => [row.sportEventParticipantId, row.id]));
  }

  async assignTiers(slot: ValuedSlot, placements: readonly HandTierPlacement[]): Promise<void> {
    // No source: a hand placement leaves the calculation's basis as it was (#3287).
    await this.prisma.$transaction((tx) => rewriteValuations(tx, placements.map((placement) => ({
      ...valuedRow(slot, placement.sportEventParticipantId),
      sportEventSlotTierId: placement.sportEventSlotTierId,
      tierOrderIndex: placement.tierOrderIndex,
    }))));
  }

  async assignSlotTiers(input: {
    slot: ValuedSlot;
    tierSettings: SlotTierSettings;
    assignments: readonly TierAssignment[];
    write: CalculatedFactsWrite;
  }): Promise<void> {
    await forgettingReads(ReadMemoKey.sportEvent, () => this.prisma.$transaction(async (tx) => {
      await rewriteValuations(tx, tierChanges(input.slot, input.assignments));
      await applyAdminOverrideSyncEffects(tx, input.write.overrideEffects, input.write.at);
      await tx.sportEventSlot.update({
        where: { id: input.slot.id },
        data: { platformTierProfileId: input.tierSettings.platformTierProfileId, tierSize: input.tierSettings.tierSize, tierSpread: input.tierSettings.spread },
      });
    }));
  }

  async assignSlotPrices(input: {
    slot: ValuedSlot;
    pricing: SlotPricing;
    assignments: readonly PriceAssignment[];
    write: CalculatedFactsWrite;
  }): Promise<void> {
    const { pricing } = input;
    await forgettingReads(ReadMemoKey.sportEvent, () => this.prisma.$transaction(async (tx) => {
      await rewriteValuations(tx, input.assignments.map((assignment) => ({
        ...valuedRow(input.slot, assignment.sportEventParticipantId),
        price: assignment.price,
        priceAssignedSource: assignment.source,
      })));
      await applyAdminOverrideSyncEffects(tx, input.write.overrideEffects, input.write.at);
      await tx.sportEventSlot.update({
        where: { id: input.slot.id },
        data: {
          platformPricingProfileId: pricing.platformPricingProfileId,
          salaryCap: pricing.salaryCap,
          pricingUnit: pricing.unit,
          topSharePercent: pricing.topSharePercent,
          floorSharePercent: pricing.floorSharePercent,
          steepness: pricing.steepness,
        },
      });
    }));
  }
}

/** A field row's valuation in one slot's set, by its keys. */
function valuedRow(slot: ValuedSlot, sportEventParticipantId: string) {
  return { sportEventId: slot.sportEventId, sportEventSlotId: slot.id, sportEventParticipantId };
}

function tierChanges(slot: ValuedSlot, assignments: readonly TierAssignment[]): ValuationChange[] {
  return assignments.map((assignment) => ({
    ...valuedRow(slot, assignment.sportEventParticipantId),
    sportEventSlotTierId: assignment.sportEventSlotTierId,
    tierOrderIndex: assignment.tierOrderIndex,
    tierAssignedSource: assignment.source,
  }));
}

/** A change to one field row's valuation in one slot's set: its tier columns, its price columns, or both. */
type ValuationChange = ReturnType<typeof valuedRow> & Partial<Pick<
  Prisma.SportEventSlotParticipantValuationUncheckedCreateInput,
  'sportEventSlotTierId' | 'tierOrderIndex' | 'tierAssignedSource' | 'price' | 'priceAssignedSource'
>>;

/**
 * Writes each field row's valuation change in a fixed number of statements, plus one per row an
 * override is kept on (#1252, #3287). Prisma has no update of many rows to different values, so
 * a changed row nothing points at is read, deleted and inserted again with the change applied,
 * keeping its id, its creation time and the columns the change leaves alone. A row a root admin's
 * override is keyed by (standing or closed: its key refuses the delete) is updated in place
 * instead. A row with no valuation in the slot's set yet gets one. Runs inside the caller's
 * transaction.
 */
async function rewriteValuations(tx: RepositoryTransactionClient, changes: readonly ValuationChange[]): Promise<void> {
  // A row changed twice in one slot keeps the later change, as two upserts in a row would leave it.
  const changesBySlot = new Map<string, Map<string, ValuationChange>>();
  for (const change of changes) {
    const slotChanges = changesBySlot.get(change.sportEventSlotId) ?? new Map<string, ValuationChange>();
    slotChanges.set(change.sportEventParticipantId, { ...slotChanges.get(change.sportEventParticipantId), ...change });
    changesBySlot.set(change.sportEventSlotId, slotChanges);
  }
  if (changesBySlot.size === 0) return;
  // With the rows, in the same read, whether any override is keyed by each (#3287): each such row
  // is written in place, the rest rewritten.
  const read = await tx.sportEventSlotParticipantValuation.findMany({
    where: {
      OR: [...changesBySlot].map(([sportEventSlotId, slotChanges]) => ({
        sportEventSlotId,
        sportEventParticipantId: { in: [...slotChanges.keys()] },
      })),
    },
    // Every column a rewritten row keeps; its update time is the rewrite's own.
    omit: { updatedAt: true },
    include: { adminOverrides: { select: { id: true }, take: 1 } },
    relationLoadStrategy: 'join',
  });
  const held = new Set(read.filter((row) => row.adminOverrides.length > 0).map((row) => row.id));
  const existing = read.map(({ adminOverrides: _overrides, ...row }) => row);
  const free = existing.filter((row) => !held.has(row.id));
  if (free.length > 0) {
    await tx.sportEventSlotParticipantValuation.deleteMany({ where: { id: { in: free.map((row) => row.id) } } });
  }
  const existingBySlot = new Map<string, Map<string, (typeof existing)[number]>>();
  for (const row of existing) {
    const slotRows = existingBySlot.get(row.sportEventSlotId) ?? new Map<string, (typeof existing)[number]>();
    slotRows.set(row.sportEventParticipantId, row);
    existingBySlot.set(row.sportEventSlotId, slotRows);
  }
  const rows = [...changesBySlot.values()].flatMap((slotChanges) => [...slotChanges.values()]).map((change) => ({ change, before: existingBySlot.get(change.sportEventSlotId)?.get(change.sportEventParticipantId) }));
  await tx.sportEventSlotParticipantValuation.createMany({
    data: rows.flatMap(({ change, before }) => {
      if (before === undefined) return [change];
      return held.has(before.id) ? [] : [{ ...before, ...change }];
    }),
  });
  await updateHeldValuations(tx, rows.flatMap(({ change, before }) => (before !== undefined && held.has(before.id) ? [{ id: before.id, change }] : [])));
}

/** Writes the change of each row an override is keyed by in place, each its own values (waits on #2834): only the rows a root admin ever overrode, a handful at most. */
async function updateHeldValuations(tx: RepositoryTransactionClient, rows: ReadonlyArray<{ id: string; change: ValuationChange }>): Promise<void> {
  for (const row of rows) await updateHeldValuation(tx, row);
}

/** One held row's change, written in place: its keys stay as they are. */
async function updateHeldValuation(tx: RepositoryTransactionClient, { id, change }: { id: string; change: ValuationChange }): Promise<void> {
  // Only the values the change names: its event, slot and row keys stay as they are.
  const { sportEventSlotTierId, tierOrderIndex, tierAssignedSource, price, priceAssignedSource } = change;
  await tx.sportEventSlotParticipantValuation.update({ where: { id }, data: {
    ...(sportEventSlotTierId === undefined ? {} : { sportEventSlotTierId }),
    ...(tierOrderIndex === undefined ? {} : { tierOrderIndex }),
    ...(tierAssignedSource === undefined ? {} : { tierAssignedSource }),
    ...(price === undefined ? {} : { price }),
    ...(priceAssignedSource === undefined ? {} : { priceAssignedSource }),
  } });
}

function countMap(ids: readonly string[], counted: Array<[string, number]>): Map<string, number> {
  const counts = new Map(ids.map((id) => [id, 0]));
  for (const [id, count] of counted) {
    counts.set(id, count);
  }
  return counts;
}

function toSport(row: Prisma.SportGetPayload<object>): SportConfig {
  return {
    id: row.id,
    sport: row.sport,
    urlSegment: row.urlSegment,
    displayOrder: row.displayOrder,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toSportLeagueSyncProviders({ syncProviders, ...row }: Prisma.SportLeagueGetPayload<{ select: typeof SPORT_LEAGUE_SYNC_SELECT }>): SportLeagueSyncProviders {
  return { ...row, syncProviders: toSyncProviders({ syncProviders }) };
}

function toSportLeague(row: Prisma.SportLeagueGetPayload<object>): SportLeague {
  return {
    id: row.id,
    sportId: row.sportId,
    name: row.name,
    urlSegment: row.urlSegment,
    currentSeasonId: row.currentSeasonId,
    timeZone: row.timeZone,
    isActive: row.isActive,
    autoReleaseDaysBeforeStart: row.autoReleaseDaysBeforeStart,
    platformTierProfileId: row.platformTierProfileId,
    platformPricingProfileId: row.platformPricingProfileId,
    platformScoringProfileId: row.platformScoringProfileId,
    platformRatingProfileId: row.platformRatingProfileId,
    platformLockProfileId: row.platformLockProfileId,
    playerPlatformTierProfileId: row.playerPlatformTierProfileId,
    noun: row.noun,
    displayOrder: row.displayOrder,
    participantType: row.participantType,
    scoringFamily: row.scoringFamily,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Whether a Game of the event is not decided (#3786), asked inside its read as a filtered count of
 * its slots that hold one (`DECIDED_MATCH_STATUSES`, the status owner's): a lateral subquery under
 * `relationLoadStrategy: 'join'`, as `NAMED_AT_OUR_KEYS_COUNT` is, so no rows and no statement.
 */
const UNDECIDED_GAME_SLOTS_COUNT = { slots: { where: { games: { some: { status: { notIn: [...DECIDED_MATCH_STATUSES] } } } } } } satisfies Prisma.SportEventCountOutputTypeSelect;

/** The event's counts its sync state reads: a provider naming our keys, and a Game not decided. */
const EVENT_SYNC_COUNT = { select: { ...NAMED_AT_OUR_KEYS_COUNT.select, ...UNDECIDED_GAME_SLOTS_COUNT } } as const;

/** An event's own row, no relations (`SportEventRow`). */
const SPORT_EVENT_ROW_SELECT = {
  id: true, sportLeagueId: true, sportLeagueSeasonId: true, name: true, venue: true, location: true, format: true,
  status: true, startDate: true, endDate: true, endDatePrecision: true, autoLifecycleEnabled: true,
} as const satisfies Prisma.SportEventSelect;

/** An event as its play moves it (`SportEventPlay`): its scoring family, and its slots with where each sits in play. */
const SPORT_EVENT_PLAY_SELECT = {
  ...SPORT_EVENT_ROW_SELECT,
  sportLeagueSeason: { select: { sportLeague: { select: { scoringFamily: true } } } },
  slots: { select: { seasonSlot: { select: { definition: { select: { id: true, key: true, slotKind: true, weekNumber: true, matchFormat: true, ...SLOT_PLACE_SELECT } } } } } },
} as const satisfies Prisma.SportEventSelect;

/** An event as an email about it names it (`SportEventNotice`): a week event's name is its league's and its slot's week. */
const SPORT_EVENT_NOTICE_SELECT = {
  id: true, name: true, startDate: true, status: true, sportLeagueId: true,
  sportLeagueSeason: { select: { sportLeague: { select: { name: true, participantType: true, scoringFamily: true, ...SPORT_LEAGUE_SPORT_SELECT } } } },
  slots: { select: { seasonSlot: { select: { definition: { select: { slotKind: true, weekNumber: true } } } } } },
} as const satisfies Prisma.SportEventSelect;

/** A draft as its warning reads it (`DraftEventToWarn`): what names it, and what its next slot's start is judged by. */
const DRAFT_EVENT_TO_WARN_SELECT = {
  ...SPORT_EVENT_NOTICE_SELECT,
  sportLeagueSeason: { select: { sportLeague: { select: { ...SPORT_EVENT_NOTICE_SELECT.sportLeagueSeason.select.sportLeague.select, timeZone: true, ...SYNC_PROVIDER_SELECT } } } },
  slots: { select: { seasonSlot: { select: { isTestData: true, definition: SPORT_EVENT_NOTICE_SELECT.slots.select.seasonSlot.select.definition } } } },
  _count: NAMED_AT_OUR_KEYS_COUNT,
} as const satisfies Prisma.SportEventSelect;

/**
 * An event as contests and event screens read it (`SportEvent`): its sport league through its
 * Season (#2004), with what the league plays differently from its sport, its Season's championship
 * year (#2003), and the slot definitions it covers. How a provider feeds it is `SPORT_EVENT_SYNC_SELECT`.
 */
const SPORT_EVENT_INCLUDE = {
  sportLeagueSeason: {
    select: {
      championshipYear: true,
      sportLeague: { select: { name: true, participantType: true, scoringFamily: true, timeZone: true, ...SPORT_LEAGUE_SPORT_SELECT } },
    },
  },
  // The slot definitions it covers (#2010): where contest templates are offered on it.
  slots: { select: { seasonSlot: { select: { definition: { select: { id: true, key: true, slotKind: true, weekNumber: true, canEndTied: true, matchFormat: true, periodUnit: true, periodCount: true, ...SLOT_PLACE_SELECT } } } } } },
} as const;

/**
 * An event's round count (#2008): its Round rows' ids, read by event, so the count is theirs. Not a
 * relation `_count`, which under the default strategy groups every row of sport_event_rounds and
 * joins the groups back, reading the whole round table on every event read.
 */
const ROUND_COUNT_SELECT = { roundSchedule: { select: { id: true } } } as const;

/** `SPORT_EVENT_INCLUDE` with the event's round count (`SportEventWithRoundCount`). */
const SPORT_EVENT_ROUND_COUNT_INCLUDE = { ...SPORT_EVENT_INCLUDE, ...ROUND_COUNT_SELECT } as const;

/** A linked event as the events sync compares it with its provider's (`SyncedSportEvent`). */
const SYNCED_SPORT_EVENT_SELECT = {
  ...SPORT_EVENT_ROW_SELECT,
  ...ROUND_COUNT_SELECT,
  sportLeagueSeason: { select: { sportLeague: { select: { name: true } } } },
  slots: { select: { seasonSlot: { select: { definition: { select: { id: true, slotKind: true, weekNumber: true, matchFormat: true } } } } } },
} as const satisfies Prisma.SportEventSelect;

/** An event's id at each provider that names it, by the provider's name. */
const PROVIDER_MAPPINGS_SELECT = {
  select: { externalId: true, provider: { select: { code: true, name: true } } },
  orderBy: { provider: { name: 'asc' } },
} as const satisfies Prisma.SportEvent$providerMappingsArgs;

/** What a provider reads an event by (`SportEventFeedReference`); its slots' test flags say which of its league's syncs it takes. */
const SPORT_EVENT_FEED_REFERENCE_SELECT = {
  id: true, sportLeagueId: true,
  providerMappings: PROVIDER_MAPPINGS_SELECT,
  sportLeagueSeason: { select: { sportLeague: { select: { ...SPORT_LEAGUE_SPORT_SELECT, ...SYNC_PROVIDER_SELECT } } } },
  slots: { select: { seasonSlot: { select: { isTestData: true } } } },
  _count: NAMED_AT_OUR_KEYS_COUNT,
} as const satisfies Prisma.SportEventSelect;

/**
 * How an event is fed (`SportEventSyncDetail`), and nothing it is shown by: its provider ids, its
 * league's sync providers and correction window, each slot's test flag (which makes it a test event,
 * #2074, read by event rather than counted), and whether a provider naming our keys can name it
 * (#3290) and it holds a Game not decided (#3786), filtered relation `_count`s that join as lateral
 * subqueries.
 */
const SPORT_EVENT_SYNC_SELECT = {
  id: true, sportLeagueId: true, status: true, startDate: true, endDate: true, endDatePrecision: true,
  autoReleaseCheckedAt: true, autoReleaseOutcome: true, autoReleaseFailedChecks: true,
  providerMappings: PROVIDER_MAPPINGS_SELECT,
  sportLeagueSeason: { select: { sportLeague: { select: { timeZone: true, ...SPORT_LEAGUE_SPORT_SELECT, ...SYNC_PROVIDER_SELECT } } } },
  slots: { select: { seasonSlot: { select: { isTestData: true, definition: { select: { slotKind: true, matchFormat: true } } } } } },
  _count: EVENT_SYNC_COUNT,
} as const satisfies Prisma.SportEventSelect;

/**
 * An event read just after it is made (`createMany`): `SPORT_EVENT_INCLUDE`, its slots also with
 * what the test slots' play-in link copy reads (`EVENT_LINK_SEASON_SLOT_SELECT`, #3693).
 */
const CREATED_SPORT_EVENT_INCLUDE = {
  ...SPORT_EVENT_INCLUDE,
  slots: { select: { seasonSlot: { select: { ...EVENT_LINK_SEASON_SLOT_SELECT, definition: { select: { ...SPORT_EVENT_INCLUDE.slots.select.seasonSlot.select.definition.select, ...EVENT_LINK_SEASON_SLOT_SELECT.definition.select } } } } } },
} as const;

/** An event read with what `eventSyncRowsOf` asks: its slots' test flags, its league's sync rows and `NAMED_AT_OUR_KEYS_COUNT`. */
type EventSyncsRow<Row extends SyncProviderRow> = {
  slots: ReadonlyArray<{ seasonSlot: { isTestData: boolean } }>;
  sportLeagueSeason: { sportLeague: Row };
  _count: Parameters<typeof nameableAtOurKeys>[0];
};

/** The league's sync rows as the event takes them (`eventSyncRowsOf`): a test event only those loaded as documents, and none when made by hand. */
function eventSyncsOf<Row extends SyncProviderRow>(row: EventSyncsRow<Row>): Row {
  return eventSyncRowsOf(row.sportLeagueSeason.sportLeague, isTestEvent(row.slots.map(({ seasonSlot }) => seasonSlot)), nameableAtOurKeys(row._count));
}

/** An event's id at one provider, with the provider's name. */
function toSportEventProviderMapping({ externalId, provider }: { externalId: string; provider: { code: ProviderCode; name: string } }): SportEventProviderMapping {
  return { providerCode: provider.code, providerName: provider.name, externalId };
}

/** How an event is fed: whether its syncs can run, the provider each reads and the last release check. */
function toSportEventSyncDetail(row: Prisma.SportEventGetPayload<{ select: typeof SPORT_EVENT_SYNC_SELECT }>): SportEventSyncDetail {
  const sportLeague = eventSyncsOf(row);
  const syncProviderCode = syncProviderCodeOf(sportLeague, ProviderSyncKind.EVENTS);
  const syncProviderName = syncProviderNameOf(sportLeague, ProviderSyncKind.EVENTS);
  const syncCorrectionHours = syncCorrectionHoursOf(sportLeague);
  return {
    id: row.id,
    sport: sportOfEvent(row),
    sportLeagueId: row.sportLeagueId,
    status: row.status,
    startDate: row.startDate,
    ...endOf(row, sportLeague.timeZone),
    providerMappings: row.providerMappings.map(toSportEventProviderMapping),
    ...(syncProviderCode !== null && { syncProviderCode }),
    kindSyncProviders: kindSyncProvidersOf(sportLeague),
    ...(syncProviderName !== null && { syncProviderName }),
    ...(syncCorrectionHours !== null && { syncCorrectionHours }),
    holdsUndecidedGame: row._count.slots > 0,
    slotDefinitions: row.slots.map(({ seasonSlot: { definition } }) => ({ slotKind: definition.slotKind, matchFormat: definition.matchFormat })),
    ...(row.autoReleaseCheckedAt !== null && row.autoReleaseOutcome !== null && {
      autoReleaseCheck: { checkedAt: row.autoReleaseCheckedAt, outcome: row.autoReleaseOutcome, failedChecks: row.autoReleaseFailedChecks },
    }),
  };
}

/** An event's end as the domain reads it (#3570): stored, its precision, and when it is over by; none with no end. */
function endOf(row: { endDate: Date | null; endDatePrecision: StartPrecision | null }, timeZone: string): Pick<SportEvent, 'endDate' | 'endDatePrecision' | 'endsBy'> {
  const endsBy = sportEventEndsBy(row, timeZone);
  return row.endDate === null || row.endDatePrecision === null || endsBy === null ? {} : { endDate: row.endDate, endDatePrecision: row.endDatePrecision, endsBy };
}

/** An event's shown name (`eventNameOf`) from a row read with its league's name and its slots' week numbers. */
function shownNameOf(row: { id: string; name: string | null; sportLeagueSeason: { sportLeague: { name: string } }; slots: ReadonlyArray<{ seasonSlot: { definition: { slotKind: SlotKind; weekNumber: number | null } } }> }) {
  return eventNameOf(row, { leagueName: row.sportLeagueSeason.sportLeague.name, slots: row.slots.map(({ seasonSlot }) => seasonSlot.definition) });
}

/** The slot definitions an event covers, in play order. */
function inCoveredOrder<Definition extends Parameters<typeof slotPlaceOf>[0] & Omit<Parameters<typeof compareCoveredSlots>[0], keyof ReturnType<typeof slotPlaceOf>>>(
  slots: ReadonlyArray<{ seasonSlot: { definition: Definition } }>,
) {
  return slots
    .map(({ seasonSlot: { definition } }) => ({ ...definition, ...slotPlaceOf(definition) }))
    .sort(compareCoveredSlots);
}

function toSportEventNotice(row: Prisma.SportEventGetPayload<{ select: typeof SPORT_EVENT_NOTICE_SELECT }>): SportEventNotice {
  const { name: sportLeagueName, participantType, scoringFamily } = row.sportLeagueSeason.sportLeague;
  return {
    id: row.id, ...shownNameOf(row), startDate: row.startDate, status: row.status, sport: sportOfEvent(row),
    sportUrlSegment: sportUrlSegmentOfEvent(row), sportLeagueId: row.sportLeagueId, sportLeagueName, participantType, scoringFamily,
  };
}

function toDraftEventToWarn(row: Prisma.SportEventGetPayload<{ select: typeof DRAFT_EVENT_TO_WARN_SELECT }>): DraftEventToWarn {
  return { ...toSportEventNotice(row), kindSyncProviders: kindSyncProvidersOf(eventSyncsOf(row)), timeZone: row.sportLeagueSeason.sportLeague.timeZone };
}

function toSyncedSportEvent(row: Prisma.SportEventGetPayload<{ select: typeof SYNCED_SPORT_EVENT_SELECT }>): SyncedSportEvent {
  return {
    id: row.id, sportLeagueId: row.sportLeagueId, sportLeagueSeasonId: row.sportLeagueSeasonId,
    ...shownNameOf(row),
    venue: row.venue, location: row.location, format: row.format,
    status: row.status, startDate: row.startDate, endDate: row.endDate, endDatePrecision: row.endDatePrecision, autoLifecycleEnabled: row.autoLifecycleEnabled,
    roundCount: row.roundSchedule.length,
    slotDefinitions: row.slots.map(({ seasonSlot: { definition } }) => ({ id: definition.id, matchFormat: definition.matchFormat })),
  };
}

function toSportEventWithRoundCount(row: Prisma.SportEventGetPayload<{ include: typeof SPORT_EVENT_ROUND_COUNT_INCLUDE }>): SportEventWithRoundCount {
  return { ...toSportEvent(row), roundCount: row.roundSchedule.length };
}

function toSportEvent(row: Prisma.SportEventGetPayload<{ include: typeof SPORT_EVENT_INCLUDE }>): SportEvent {
  const { sportLeague } = row.sportLeagueSeason;
  return {
    id: row.id,
    sport: sportOfEvent(row),
    sportUrlSegment: sportUrlSegmentOfEvent(row),
    ...shownNameOf(row),
    venue: row.venue ?? undefined,
    location: row.location ?? undefined,
    ...(row.format !== null && { format: row.format }),
    status: row.status,
    startDate: row.startDate,
    ...endOf(row, sportLeague.timeZone),
    slotDefinitions: inCoveredOrder(row.slots)
      .map((definition) => ({ id: definition.id, slotKind: definition.slotKind, canEndTied: definition.canEndTied, periods: slotPeriodsOf(definition), matchFormat: definition.matchFormat })),
    sportLeagueSeasonId: row.sportLeagueSeasonId,
    championshipYear: row.sportLeagueSeason.championshipYear,
    sportLeagueId: row.sportLeagueId,
    participantType: sportLeague.participantType,
    scoringFamily: sportLeague.scoringFamily,
    autoLifecycleEnabled: row.autoLifecycleEnabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The event slot row a round to create is played in, refused when its event does not cover that Season slot. */
function requiredEventSlotId(eventSlotOf: ReadonlyMap<string, { id: string; sportEventId: string }>, round: SportEventRoundCreate): string {
  const eventSlot = eventSlotOf.get(round.seasonSlotId);
  if (eventSlot?.sportEventId !== round.sportEventId) throw new Error(`Sport event ${round.sportEventId} does not cover Season slot ${round.seasonSlotId}.`);
  return eventSlot.id;
}

/** A round with the slot it is played in (#2006). */
const ROUND_SLOT_INCLUDE = { eventSlot: ROUND_EVENT_SLOT_SELECT } as const satisfies Prisma.SportEventRoundInclude;

function toSportEventRound(row: Prisma.SportEventRoundGetPayload<{ include: typeof ROUND_SLOT_INCLUDE }>): SportEventRound {
  return {
    id: row.id,
    sportEventId: row.sportEventId,
    roundNumber: row.roundNumber,
    scheduledDate: row.scheduledDate,
    scheduledEndAt: row.scheduledEndAt,
    slot: toRoundSlot(row.eventSlot),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The field columns a patch sets; undefined leaves one alone, null clears it. */
function fieldPatch(patch: SportEventParticipantPatch) {
  return {
    ...(patch.status !== undefined && { status: patch.status }),
    ...(patch.ranking !== undefined && { ranking: patch.ranking }),
    ...(patch.oddsToWin !== undefined && { oddsToWin: patch.oddsToWin }),
    ...(patch.seedNumber !== undefined && { seedNumber: patch.seedNumber }),
  };
}

export function toSportEventParticipant(row: Prisma.SportEventParticipantGetPayload<object>): SportEventParticipant {
  return {
    id: row.id,
    sportEventId: row.sportEventId,
    participantId: row.participantId,
    status: row.status,
    ranking: row.ranking ?? undefined,
    oddsToWin: row.oddsToWin === null ? undefined : Number(row.oddsToWin),
    seedNumber: row.seedNumber ?? undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function tierColumns(tier: SportEventSlotTierDefinition) {
  return { tierKey: tier.tierKey, tierNumber: tier.tierNumber };
}

function toTier(row: Prisma.SportEventSlotTierGetPayload<object>): SportEventSlotTier {
  return {
    id: row.id,
    sportEventSlotId: row.sportEventSlotId,
    ...tierColumns(row),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** A field row's valuation in its set, with the standing overrides that hold its tier or price by hand (#3287). */
function valuationWithHandValues(row: FieldRow['valuations'][number] | undefined): Pick<SportEventParticipantView, 'valuation' | 'handValues'> {
  if (row === undefined) return { valuation: null, handValues: NO_HAND_VALUES };
  const { adminOverrides, ...valuation } = row;
  const overrideOf = (fact: AdminOverrideFact) => adminOverrides.find((override) => override.fact === fact)?.id ?? null;
  return { valuation: toValuation(valuation), handValues: { tierOverrideId: overrideOf(AdminOverrideFact.SLOT_VALUATION_TIER), priceOverrideId: overrideOf(AdminOverrideFact.SLOT_VALUATION_PRICE) } };
}

const NO_HAND_VALUES = { tierOverrideId: null, priceOverrideId: null } as const;

function toValuation(row: Prisma.SportEventSlotParticipantValuationGetPayload<object>): SportEventSlotParticipantValuation {
  return {
    id: row.id,
    sportEventSlotId: row.sportEventSlotId,
    sportEventParticipantId: row.sportEventParticipantId,
    sportEventSlotTierId: row.sportEventSlotTierId,
    tierOrderIndex: row.tierOrderIndex,
    tierAssignedSource: row.tierAssignedSource,
    price: row.price === null ? null : Number(row.price),
    priceAssignedSource: row.priceAssignedSource,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Notified events in play: `IN_PROGRESS` ones, as the scheduled live-score sweep reads them (live-only). */
const LIVE_EVENTS = { status: SportEventStatus.IN_PROGRESS } as const satisfies Prisma.SportEventWhereInput;

/**
 * For a start notification, also `SCHEDULED` auto-lifecycle events with a slot due to start by
 * `startedBy` (#1499, by the one slot rule `isSeasonSlotDue`, never the event's computed start),
 * which the lifecycle sweep has yet to move (due-to-start). A day-only slot is due once its day has
 * begun in its league's zone (#3097), so the feed's start notification on that day is heard.
 */
function liveOrDueToStart(startedBy: Date, dueInBand: readonly string[]): Prisma.SportEventWhereInput {
  return {
    OR: [
      LIVE_EVENTS,
      { status: SportEventStatus.SCHEDULED, autoLifecycleEnabled: true, ...sportEventSlotDueWhere(startedBy, dueInBand) },
    ],
  };
}

function notifiedEventSelect(providerCode: ProviderCode) {
  return {
    id: true,
    ...SPORT_EVENT_SPORT_SELECT,
    providerMappings: { where: { provider: { code: providerCode } }, select: { externalId: true } },
  } as const satisfies Prisma.SportEventSelect;
}

function toNotifiedEvent(row: Prisma.SportEventGetPayload<{ select: ReturnType<typeof notifiedEventSelect> }>, providerCode: ProviderCode): ProviderNotifiedEvent {
  return {
    sportEventId: row.id,
    sport: sportOfEvent(row),
    providerCode,
    // An event has at most one mapping per provider.
    externalId: row.providerMappings.at(0)?.externalId ?? null,
  };
}

/** The columns of a field row a field sync reads. */
const FED_FIELD_ROW_SELECT = { id: true, participantId: true, status: true, ranking: true, oddsToWin: true, seedNumber: true } as const;

function toFedFieldRow(row: { id: string; participantId: string; status: SportEventParticipantStatus; ranking: number | null; oddsToWin: Prisma.Decimal | null; seedNumber: number | null }): FedFieldRow {
  return { id: row.id, participantId: row.participantId, status: row.status, ranking: row.ranking, oddsToWin: row.oddsToWin === null ? null : Number(row.oddsToWin), seedNumber: row.seedNumber };
}

/** The mapping row an event's provider ref gives it, under its league's events mapping; throws for a ref of another provider. */
function refRowOf(
  input: SportEventCreate,
  sportEventId: string,
  eventsMapping: { id: string; providerLeague: { provider: { id: string; code: ProviderCode } } } | null,
): Prisma.SportEventProviderMappingCreateManyInput {
  const ref = input.providerRef;
  if (ref === undefined || eventsMapping === null || eventsMapping.providerLeague.provider.code !== ref.providerCode) {
    throw new Error(`Season ${input.sportLeagueSeasonId}'s league is not synced from provider ${ref?.providerCode ?? 'none'}.`);
  }
  return { sportEventId, providerId: eventsMapping.providerLeague.provider.id, sportLeagueProviderMappingId: eventsMapping.id, externalId: ref.externalId };
}
