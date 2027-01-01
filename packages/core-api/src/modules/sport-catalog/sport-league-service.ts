/**
 * SportLeagueService — cross-sport SportLeague CRUD and the sport league's roster: its
 * participants, each of whom belongs to it alone (#1853), and their current ranking there.
 * Nothing here is golf-shaped.
 *
 * A ranking is sport-league-scoped, not year-scoped: it does not reset every year.
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type {
  ParticipantRanking,
  ContestSetupRepository,
  SportLeagueParticipantRepository,
  BracketSeatRepository,
  PlatformPricingProfileRepository,
  PlatformRatingProfileRepository,
  PlatformLockProfileRepository,
  PlatformScoringProfileRepository,
  SlotPlayReader,
  SportEventRepository,
  SportLeagueRepository,
  SportLeagueSeasonRepository,
  SportLeagueEdit,
  SportLeagueUses,
  SportRepository,
  PlatformTierProfileRepository,
  ProviderDefinitionMappingRepository,
  ProviderSettingsRepository,
  ContestRepository,
  CupRepository,
  EventPageRepository,
  ProviderSyncFindingRepository,
  AdminOverrideRepository,
  UnfinishedRankedContest,
  SportEventContestReader,
} from '@poolmaster/shared/db';
import type { ProviderRemapRows } from '../ingestion/remap/provider-remap-rows';
import type { ClutchCardOfferingReader, UnfinishedPlayerPickContests } from './clutch-card-offering-reader';
import { SyncSwitchNewProviderValue, type SyncSwitchOverrideOutcome } from '@poolmaster/contract';
import {
  ProviderSyncKind,
  hasSwitchOnProvider,
  syncProviderOf,
  syncKindsOffered,
  SyncProviderChangeBlocker,
  SyncProviderChangeState,
  type AdminOverrideFact,
  type AdminOverrideNamedLocation,
  BackgroundJobStatus,
  FieldOrderBasis,
  findThinPlayoffTier,
  PLAYOFF_TIER_TEAMS_MIN,
  type PlatformTierProfile,
  ProviderSyncFindingSeverity,
  rankedTopNBeyondPoll,
  type SportLeagueParticipant,
  type ProviderCode,
  type ProviderLeagueSettings,
  type ProviderSettings,
  type ContestType,
  type Sport,
  type SportConfig,
  type SportLeague,
  type SportLeagueSyncProviders,
  type SportLeagueSeasonSlot,
  providerRowOf,
  type ProviderRowRef,
  CLUTCH_CARD_PROFILE_COLUMNS,
  changeTakesClutchCardAway,
  CLUTCH_CARD_SYNCS,
  type LockProfileChangeConsequence,
  type StartWithPrecision,
} from '@poolmaster/shared/domain';
import { SportCatalogError } from './errors';
import { DomainEventType, type DomainEvents } from '../domain-events';
import type { JobsForWrite } from '../background-jobs/background-job-queue';
import type { LockTimeService } from '../events/lock-time-service';
import { toProviderSwitchNotReadyDetails, toStrandedClutchCards } from '../../mappers/sport-catalog.mapper';
import { requireSport } from './sport-row';
import type { SportLeagueSyncReads } from './sport-league-sync-reader';
import { isRemapTarget } from '../ingestion/remap/remap-target';
import { adminOverrideFactsWrittenBy, syncSwitchOutcomeOf } from '../admin-overrides/fact-policies';
import type { AdminOverridePlaces } from '../admin-overrides/admin-override-places';
import { requireYearOpen, type ChampionshipYearFrozenRead } from '../championship/year-open';

/** A row of the sport league list: the league with its sport, its syncs' providers, its two counts and its contest types. */
export interface SportLeagueSummary extends SportLeague, Pick<SportLeagueSyncProviders, 'syncProviders'> {
  sport: Sport;
  /** Its sport's stored URL segment and display order (#2042), read from the sport row. */
  sportUrlSegment: string;
  sportDisplayOrder: number;
  participantCount: number;
  /** Events of the sport league, every year. */
  sportEventCount: number;
  /** The contest types its active templates offer, in its own order (#2020). */
  contestTypes: ContestType[];
}

/** A sport league's settings with the provider each of its syncs reads, as a change of either judges them together. */
type LeagueWithSyncs = SportLeague & Pick<SportLeagueSyncProviders, 'syncProviders'>;

/** A provider league with its provider, as far as choosing a sport league's sync needs them. */
export interface SyncProviderLeagueCandidate {
  provider: Pick<ProviderSettings, 'id' | 'code' | 'name' | 'isEnabled' | 'hasPlayerStats'>;
  league: Pick<ProviderLeagueSettings, 'id' | 'name' | 'sport' | 'isEnabled' | 'code' | 'listsPlayers'>;
}

/**
 * The providers as far as a sport league's event sync needs them (#1997): provider leagues with
 * their providers, read from their rows when the request asks (#3383), and whether this task has
 * an adapter with a reader for a league (the app's `ProviderRegistry`, by Provider code, #2073).
 */
export interface SportDataProviderLookup {
  /** Every provider league that is switched on, of a provider that is switched on, each with its provider (#2064). */
  enabledLeagues(): Promise<SyncProviderLeagueCandidate[]>;
  /** One provider league with its provider, switched on or off; null when there is none. */
  findLeague(providerLeagueId: string): Promise<SyncProviderLeagueCandidate | null>;
  /** Whether the Provider's adapter was built here and has a reader for its league with this code. */
  hasReaderFor(providerCode: ProviderCode, providerLeagueCode: string): boolean;
}

/** A provider league a sport league may sync from, as its settings list it (#2064). */
export interface SyncableProviderLeague {
  providerLeagueId: string;
  providerLeagueName: string;
  providerName: string;
  /**
   * Whether Run re-mapping may target it (#2032): the league syncs from another provider league
   * and is already mapped to this one. A new provider's mapping comes with the migration that adds it.
   */
  remapTarget: boolean;
}

/** A save of a sport league's settings: the league as it leaves it, and what a new lock profile moves (#3080). */
export interface SportLeagueUpdated {
  sportLeague: SportLeague;
  /** Null unless the save named another lock profile. */
  lockProfileChange: LockProfileChangeConsequence | null;
}

export interface SportLeagueServiceDeps {
  /** Whether the row's championship year takes no change any more (#4017): each root admin write here is refused then (`requireYearOpen`). */
  years: ChampionshipYearFrozenRead;
  sports: SportRepository;
  sportLeagues: Pick<SportLeagueRepository, 'delete' | 'edit' | 'ensureMapping' | 'existsById' | 'findAll' | 'findCurrentSeason' | 'findNames' | 'findSettings' | 'lockForDelete' | 'setActive' | 'setSyncProviders'>;
  /** Which provider each of a league's syncs reads (#3994). */
  sportLeagueSyncs: Pick<SportLeagueSyncReads, 'findSyncProviders' | 'findSyncProvidersOf'>;
  sportEvents: Pick<SportEventRepository, 'countBySportLeagues' | 'delete'>;
  /** The contests on a test slot's event, which hold the slot. */
  sportEventContests: Pick<SportEventContestReader, 'countAllOnEvent'>;
  participants: Pick<SportLeagueParticipantRepository, 'countBySportLeagues' | 'findBySportLeague' | 'updateRankings'>;
  /** Which contest types each sport league's active templates offer (#2020), whether one picks players (#3288), and where its tiered ones play (#4367). */
  templates: Pick<ContestSetupRepository, 'findContestTypesOfSetups' | 'findSlotDefinitionIdsOfTieredSetups' | 'hasSetupPickingPlayers' | 'countSetupsOfSportLeague'>;
  /** The published brackets of the league's playoffs, whose full fields its tier profile lays out (#4367). */
  bracketSeats: Pick<BracketSeatRepository, 'findPublishedSeatsOfCompetitions'>;
  /** The event pages and the leagues' cups on a sport league, which keep it from being deleted (#1400). */
  eventPages: Pick<EventPageRepository, 'countOfSportLeague'>;
  cups: Pick<CupRepository, 'countOfSportLeague'>;
  /** Whether the league's mapping to a provider league names a position, so its roster can sync from there (#3288). */
  definitionMappings: Pick<ProviderDefinitionMappingRepository, 'namesPosition'>;
  /** Whether this environment allows made-up test data (`allowsTestData`, #3282). */
  allowsTestData: boolean;
  /** Where a labelled test slot is added (#2004) and removed (#2075). */
  seasons: Pick<SportLeagueSeasonRepository, 'createTestSlot' | 'deleteTestSlot' | 'findTestSlotFacts'>;
  /** The event on a test slot, which goes with it. */
  slotPlays: Pick<SlotPlayReader, 'findEventIdOnSlot'>;
  /** Which providers can sync a sport league's events (domain-model-concepts §1 *The sync owns events*). */
  providers: SportDataProviderLookup;
  /** The profiles a sport league names one of each (#1844). */
  platformTierProfiles: Pick<PlatformTierProfileRepository, 'findById' | 'findBySportLeague'>;
  platformPricingProfiles: Pick<PlatformPricingProfileRepository, 'findById' | 'findBySportLeague'>;
  /** The scoring profile a sport league may name (#2027). */
  platformScoringProfiles: Pick<PlatformScoringProfileRepository, 'exists'>;
  platformRatingProfiles: Pick<PlatformRatingProfileRepository, 'exists'>;
  /** The lock profile a sport league names (#3080). */
  platformLockProfiles: Pick<PlatformLockProfileRepository, 'findById'>;
  /** What a new lock profile moves (#3080), by the one lock rule, from one read of the league's unfinished events. */
  lockTimes: Pick<LockTimeService, 'lockProfileChange'>;
  /** What follows a new lock profile: its events' locks are worked out again by job. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  /** The open ERROR findings that hold a provider switch back (#2032). */
  findings: Pick<ProviderSyncFindingRepository, 'countOpen' | 'resolveOpenBelowError'>;
  /** The re-map onto the provider league a switch waits to have finished, and the provider leagues a re-map may target (#2032). */
  remapRuns: Pick<ProviderRemapRows, 'findLatestRemap'>;
  /** The open ranked pick'em contests that wait on the league's poll (#2567), asked of the contests owner. */
  rankedContests: Pick<ContestRepository, 'findUnfinishedRankedContests'>;
  /** How many teams the poll of a switch's provider league ranks (#2567), asked of the providers' owner. */
  providerPollSizes: Pick<ProviderSettingsRepository, 'findPollRankCounts'>;
  /** The standing overrides a switch of the syncs that write their facts reaches (#3288). */
  overrides: Pick<AdminOverrideRepository, 'standingOverridesOfLeague' | 'deleteOfSportLeague'>;
  /** What a switch's preview names each of those overrides by. */
  overridePlaces: Pick<AdminOverridePlaces, 'named'>;
  /** A league's unfinished player-pick contests, which keep the profiles its Clutch Card offer reads (#3520). */
  clutchCards: Pick<ClutchCardOfferingReader, 'holdUnfinishedPlayerPickContests' | 'findUnfinishedPlayerPickContests' | 'holdStatsProviderOf'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** A root admin's choice of the provider league some of a sport league's syncs read (#3288). */
export interface SyncProviderChangeRequest {
  /** The syncs it is for; undefined: every sync the provider league offers the league. */
  syncKinds?: readonly ProviderSyncKind[];
  /** Null turns them off. */
  providerLeagueId: string | null;
}

/** A standing admin override a provider change reaches, and what the first sync from the new provider does to it. */
export interface SyncProviderChangeOverride {
  adminOverrideId: string;
  fact: AdminOverrideFact;
  /** Where its value is: its subject's ids, and its event or Season with its name. */
  named: AdminOverrideNamedLocation;
  outcome: SyncSwitchOverrideOutcome;
  /** Whether the new provider's value agrees with it, as the newest finished re-map onto it compared them. */
  newProviderValue: SyncSwitchNewProviderValue;
}

/** What a change of sync providers will do (`SportLeagueService.previewSyncProviderChange`). */
export interface SyncProviderChange {
  state: SyncProviderChangeState;
  /** The syncs the change writes, in sync kind order. */
  syncKinds: ProviderSyncKind[];
  /** Those that move from one provider league to another. */
  switching: ProviderSyncKind[];
  covered: ProviderSyncKind[];
  uncovered: ProviderSyncKind[];
  blockers: SyncProviderChangeBlocker[];
  openErrorFindings: number;
  /** The ranked pick'em contests not yet final the new provider league's poll cannot cover (RANKED_POLL_TOO_SHORT). */
  strandedRankedContests: UnfinishedRankedContest[];
  /**
   * The Clutch Cards not yet final that would lose the player stats they need (CLUTCH_CARD_RUNNING,
   * #3536): the change takes the box scores sync to a provider that sends none, or turns it off.
   */
  strandedClutchCards: UnfinishedPlayerPickContests;
  overrides: SyncProviderChangeOverride[];
  /**
   * Whether Run re-mapping onto the provider league is what the change waits for and can be queued
   * (#2032): its re-map has not finished, the switching syncs read one provider league now, and the
   * league is mapped to the new one.
   */
  remapOffered: boolean;
  /** The Provider rows with a provider league a sync reads now and none reads after the change: their open warnings and notices close on it. */
  providersLeft: ProviderRowRef[];
}

/** The contests a message names: the first few by name, and how many more there are. */
function namedContests(stranded: UnfinishedPlayerPickContests): string {
  const more = stranded.total - stranded.contests.length;
  return stranded.contests.map((contest) => contest.name).join(', ') + (more > 0 ? ` and ${String(more)} more` : '');
}

const NO_UNFINISHED: UnfinishedPlayerPickContests = { contests: [], total: 0 };

/** The stranded ranked contests a refusal names, each with its top N. */
function strandedText(change: Pick<SyncProviderChange, 'strandedRankedContests' | 'strandedClutchCards'>): string {
  const ranked = change.strandedRankedContests.length === 0 ? '' : `; ranked pick'em contests the new poll cannot cover: ${change.strandedRankedContests.map((contest) => `${contest.name} (top ${contest.rankedTopN})`).join(', ')}`;
  const clutchCards = change.strandedClutchCards.total === 0 ? '' : `; Clutch Cards that need the player stats it would lose: ${namedContests(change.strandedClutchCards)}`;
  return ranked + clutchCards;
}

/**
 * Whether a change may write a sync a Clutch Card reads (#3536, #3878: its player stats or its
 * roster): it names one, or names none (every sync the provider league offers), or turns the events sync off,
 * which turns every sync off. Read before the change is worked out, to hold the league first.
 */
function mayWriteClutchCardSyncs(request: SyncProviderChangeRequest): boolean {
  if (request.syncKinds === undefined || request.syncKinds.some((kind) => CLUTCH_CARD_SYNCS.includes(kind))) return true;
  return request.providerLeagueId === null && request.syncKinds.includes(ProviderSyncKind.EVENTS);
}

/** Which of a sport league's syncs read a provider after a change. */
export type SyncProvidersSelected = Pick<SyncProviderChange, 'covered' | 'uncovered'>;

/** The two profiles a sport league names (#1844). */
export interface SportLeagueProfileIds {
  platformTierProfileId: string;
  platformPricingProfileId: string;
}

/** Owns sport leagues and their participants' membership and ranking. */
export class SportLeagueService {
  constructor(private readonly deps: SportLeagueServiceDeps) {}

  /**
   * Every sport league, or one sport's; the one list that takes a sport (#203 stage 2, decision 5).
   * In the platform's sport league order, as the repository reads them (#3140, #3222), so no
   * client re-sorts it.
   * Don't use for: one sport league's settings. Use `getSportLeagueSettings`; for how the leagues are doing,
   * `SportLeagueOverviewService.listOverviews`.
   */
  async listSportLeagues(filters: { sport?: Sport } = {}): Promise<SportLeagueSummary[]> {
    const sportId = filters.sport ? (await requireSport(this.deps.sports, filters.sport)).id : undefined;
    return this.summarize(await this.deps.sportLeagues.findAll({ sportId }));
  }

  /**
   * One sport league's settings, on or off, as a root admin reads and edits them. Null when there is
   * none. Its own row alone (#4022): no count, no sport and no contest type.
   * Called by: the sport league settings dialog, through `getSportLeagueSettings`.
   * Don't use for: several sport leagues (`listSportLeagues`), the provider its syncs read
   * (`selectSyncProviders` and the league's Syncs card), or one fact another read of the page can carry.
   */
  async getSportLeagueSettings(sportLeagueId: string): Promise<SportLeague | null> {
    return this.deps.sportLeagues.findSettings(sportLeagueId);
  }

  /**
   * A labelled test slot of one of the league's slot definitions, in its current Season (#2004,
   * plan §2): QA's test events are made on these, and the sync never reads or writes them. 404
   * SPORT_LEAGUE_NOT_FOUND, SLOT_DEFINITION_NOT_FOUND; 409 SPORT_LEAGUE_HAS_NO_SEASON,
   * TEST_SLOT_ENDS_BEFORE_START, SLOT_COMPETITION_NOT_IN_SEASON; 409 TEST_SLOT_LABEL_TAKEN; 403
   * TEST_DATA_NOT_ALLOWED in an environment that allows no test data (#3282), where nothing is made;
   * 409 CHAMPIONSHIP_YEAR_CLOSED while that Season's championship year is closing or settled (#4017).
   */
  async createTestSlot(
    sportLeagueId: string,
    input: { slotDefinitionId: string; label: string; start: StartWithPrecision; end: StartWithPrecision | null },
  ): Promise<SportLeagueSeasonSlot> {
    if (!this.deps.allowsTestData) {
      this.deps.logger?.warn({ action: 'sportLeagues.testSlotRefused', sportLeagueId }, 'Refused to make a test slot where test data is not allowed');
      throw new SportCatalogError('This environment allows no test data, so no test slot can be made here.', 'TEST_DATA_NOT_ALLOWED', 403);
    }
    const sportLeague = await this.deps.sportLeagues.findCurrentSeason(sportLeagueId);
    if (!sportLeague) throw new SportCatalogError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    if (sportLeague.currentSeasonId === null) {
      throw new SportCatalogError(`${sportLeague.name} has no current Season.`, 'SPORT_LEAGUE_HAS_NO_SEASON', 422);
    }
    // A slot of one game ends when it starts, as the model allows a synced one to (#3290).
    if (input.end !== null && input.end.at.getTime() < input.start.at.getTime()) {
      throw new SportCatalogError('A test slot must not end before it starts.', 'TEST_SLOT_ENDS_BEFORE_START', 422);
    }
    await requireYearOpen(this.deps.years, { sportLeagueSeasonId: sportLeague.currentSeasonId });
    const created = await this.deps.seasons.createTestSlot({ ...input, sportLeagueId, sportLeagueSeasonId: sportLeague.currentSeasonId });
    if (created.outcome === 'LABEL_TAKEN') {
      throw new SportCatalogError(`The current Season already has a test slot labelled "${input.label}" on that definition.`, 'TEST_SLOT_LABEL_TAKEN', 409);
    }
    if (created.outcome === 'DEFINITION_NOT_FOUND') {
      throw new SportCatalogError(`Slot definition ${input.slotDefinitionId} is not one of ${sportLeague.name}'s.`, 'SLOT_DEFINITION_NOT_FOUND', 404);
    }
    if (created.outcome === 'COMPETITION_NOT_IN_SEASON') {
      throw new SportCatalogError(`${sportLeague.name}'s current Season does not have the competition slot definition ${input.slotDefinitionId} is in.`, 'SLOT_COMPETITION_NOT_IN_SEASON', 422);
    }
    const { slot } = created;
    this.deps.logger?.info({ sportLeagueId, sportLeagueSeasonId: sportLeague.currentSeasonId, seasonSlotId: slot.id, label: input.label }, 'Created test slot');
    return slot;
  }

  /**
   * Removes a test slot (#2075) in one transaction: the test event on it, the slot, and each test
   * participant on that event's field that no other field holds (#2096); no other participant. How a browser journey cleans up after itself, and
   * the residue sweep after a journey that could not. 404 SEASON_SLOT_NOT_FOUND for a slot that is
   * not the league's; 422 SEASON_SLOT_NOT_TEST for one the sync keeps; 409 EVENT_HAS_CONTESTS while
   * a contest still covers its event, which goes first. A slot holds at most one event.
   * 409 CHAMPIONSHIP_YEAR_CLOSED once its championship year is closing or settled (#4017).
   */
  async deleteTestSlot(sportLeagueId: string, seasonSlotId: string): Promise<void> {
    const found = await this.deps.seasons.findTestSlotFacts(seasonSlotId);
    if (found === null || found.sportLeagueId !== sportLeagueId) {
      throw new SportCatalogError(`Season slot ${seasonSlotId} is not one of sport league ${sportLeagueId}'s.`, 'SEASON_SLOT_NOT_FOUND', 404);
    }
    if (!found.isTestData) {
      throw new SportCatalogError('Only a test slot can be removed; the sync keeps every other.', 'SEASON_SLOT_NOT_TEST', 422);
    }
    await requireYearOpen(this.deps.years, { seasonSlotId });
    const sportEventId = await this.deps.slotPlays.findEventIdOnSlot(seasonSlotId);
    if (sportEventId !== null) {
      const contests = await this.deps.sportEventContests.countAllOnEvent(sportEventId);
      if (contests > 0) {
        throw new SportCatalogError(`The test slot's event has ${contests} contest(s); remove them first.`, 'EVENT_HAS_CONTESTS', 409);
      }
    }
    // The event first, its owner's delete, then the slot it stood on: the route's one unit of work.
    if (sportEventId !== null) await this.deps.sportEvents.delete(sportEventId, []);
    await this.deps.seasons.deleteTestSlot(seasonSlotId);
    this.deps.logger?.info({ sportLeagueId, seasonSlotId, sportEventId }, 'Removed test slot');
  }

  /**
   * 404 SPORT_LEAGUE_NOT_FOUND for an unknown sport league. Its current Season is never set here:
   * the daily recompute sets it (#2003).
   *
   * Which provider each sync reads is `selectSyncProviders`' (#3288). An active league needs its
   * events provider: 409 SPORT_LEAGUE_NOT_SYNCED turning on a league with none.
   *
   * `platformTierProfileId` and `platformPricingProfileId` pick the league's profiles (#1844): 404
   * PLATFORM_TIER_PROFILE_NOT_FOUND or PLATFORM_PRICING_PROFILE_NOT_FOUND for one that does not exist,
   * 422 PROFILE_FIRST_SOURCES_DIFFER when the two profiles the league would have start with
   * different sources (#2160), 409 PLATFORM_TIER_PROFILE_TIER_TOO_SMALL when the tier profile would
   * leave a team playoff's tier with too few teams (#4367). An event
   * already made keeps its tiers; its next auto-tiering and a never-priced field's next pricing
   * read the new profile.
   */
  async updateSportLeague(
    sportLeagueId: string,
    updates: SportLeagueEdit & { isActive?: boolean }
  ): Promise<SportLeagueUpdated> {
    // An edit of the offer's profiles holds the league first, so a Clutch Card created meanwhile is
    // counted below or reads the league as this edit leaves it (#3520).
    const touchesOffer = CLUTCH_CARD_PROFILE_COLUMNS.some((column) => updates[column] !== undefined);
    const unfinished = touchesOffer ? await this.deps.clutchCards.holdUnfinishedPlayerPickContests(sportLeagueId) : NO_UNFINISHED;
    const sportLeague = await this.requireLeagueWithSyncs(sportLeagueId);
    this.assertClutchCardsKeepProfiles(sportLeague, updates, unfinished);
    if (updates.isActive === true) this.assertActiveLeagueSynced(sportLeague, { hasEvents: hasSwitchOnProvider(sportLeague) });
    await this.assertProfilesFit(sportLeague, updates);
    await this.assertScoringProfileExists(updates.platformScoringProfileId);
    await this.assertRatingProfileExists(updates.platformRatingProfileId);
    await this.assertPlayerTierProfileFits(updates.playerPlatformTierProfileId);
    const details: SportLeagueEdit = {
      name: updates.name,
      autoReleaseDaysBeforeStart: updates.autoReleaseDaysBeforeStart,
      platformTierProfileId: updates.platformTierProfileId,
      platformPricingProfileId: updates.platformPricingProfileId,
      platformScoringProfileId: updates.platformScoringProfileId,
      platformRatingProfileId: updates.platformRatingProfileId,
      platformLockProfileId: updates.platformLockProfileId,
      playerPlatformTierProfileId: updates.playerPlatformTierProfileId,
    };
    // A new lock profile works out again the locks of the league's events it moves, by job, queued
    // with the edit (#3080); its consequence is counted from the read those jobs follow.
    const lockChange = await this.lockProfileChangeOf(sportLeague, updates.platformLockProfileId);
    // Whether the league is on is its own switch (#3024); a request may carry it, its details, or both.
    let updated: SportLeague = sportLeague;
    if (Object.values(details).some((value: unknown) => value !== undefined)) updated = await this.deps.sportLeagues.edit(sportLeagueId, details, { jobs: lockChange?.followUps.jobs ?? [] });
    lockChange?.followUps.queued();
    if (updates.isActive !== undefined) updated = await this.deps.sportLeagues.setActive(sportLeagueId, updates.isActive);
    if (updates.platformTierProfileId !== undefined && updates.platformTierProfileId !== sportLeague.platformTierProfileId) {
      this.deps.logger?.info({ sportLeagueId, platformTierProfileId: updates.platformTierProfileId }, 'Set sport league tier profile');
    }
    if (updates.platformPricingProfileId !== undefined && updates.platformPricingProfileId !== sportLeague.platformPricingProfileId) {
      this.deps.logger?.info({ sportLeagueId, platformPricingProfileId: updates.platformPricingProfileId }, 'Set sport league pricing profile');
    }
    if (updates.platformScoringProfileId !== undefined && updates.platformScoringProfileId !== sportLeague.platformScoringProfileId) {
      this.deps.logger?.info({ sportLeagueId, platformScoringProfileId: updates.platformScoringProfileId }, 'Set sport league scoring profile');
    }
    if (updates.platformRatingProfileId !== undefined && updates.platformRatingProfileId !== sportLeague.platformRatingProfileId) {
      this.deps.logger?.info({ sportLeagueId, platformRatingProfileId: updates.platformRatingProfileId }, 'Set sport league rating profile');
    }
    if (lockChange !== null) {
      this.deps.logger?.info({ sportLeagueId, platformLockProfileId: updates.platformLockProfileId, ...lockChange.consequence }, 'Set sport league lock profile');
    }
    if (updates.playerPlatformTierProfileId !== undefined && updates.playerPlatformTierProfileId !== sportLeague.playerPlatformTierProfileId) {
      this.deps.logger?.info({ sportLeagueId, playerPlatformTierProfileId: updates.playerPlatformTierProfileId }, 'Set sport league player tier profile');
    }
    if (updates.autoReleaseDaysBeforeStart !== undefined && updates.autoReleaseDaysBeforeStart !== sportLeague.autoReleaseDaysBeforeStart) {
      this.deps.logger?.info({ sportLeagueId, autoReleaseDaysBeforeStart: updates.autoReleaseDaysBeforeStart }, 'Set sport league automatic release window');
    }
    return { sportLeague: updated, lockProfileChange: lockChange?.consequence ?? null };
  }

  /**
   * A new lock profile's change (#3080): null when the save names none, or the one the league
   * already names. 404 PLATFORM_LOCK_PROFILE_NOT_FOUND for one that does not exist.
   *
   * The league's current profile is read without a lock. Accepted: two root admins saving one
   * league's profile at the same moment, the second setting it back, can read the first's "from"
   * before it commits and queue nothing, leaving locks on the replaced profile until the next
   * refresh of each event. Taking the league row first, only when the profile changes, would close it.
   */
  private async lockProfileChangeOf(sportLeague: SportLeague, platformLockProfileId: string | undefined): Promise<{ consequence: LockProfileChangeConsequence; followUps: JobsForWrite } | null> {
    if (platformLockProfileId === undefined || platformLockProfileId === sportLeague.platformLockProfileId) return null;
    const profile = await this.deps.platformLockProfiles.findById(platformLockProfileId);
    if (profile === null) throw new SportCatalogError(`Lock profile ${platformLockProfileId} was not found.`, 'PLATFORM_LOCK_PROFILE_NOT_FOUND', 404);
    const change = await this.deps.lockTimes.lockProfileChange(sportLeague.id, profile);
    const followUps = await this.deps.domainEvents.collect({
      type: DomainEventType.SPORT_LEAGUE_LOCK_PROFILE_CHANGED,
      sportLeagueId: sportLeague.id,
      fromPlatformLockProfileId: sportLeague.platformLockProfileId,
      toPlatformLockProfileId: platformLockProfileId,
      sportEventIds: change.sportEventIds,
    });
    return { consequence: change.consequence, followUps };
  }

  /**
   * A root admin chooses the provider league some of a sport league's syncs read (#3288), the one
   * writer of a league's sync rows: `PUT /sport-leagues/{id}/sync-providers`. Refused as its
   * preview (`previewSyncProviderChange`) says, by the same function; 409 PROVIDER_SWITCH_NOT_READY
   * unless that preview is READY. The provider a switching sync read has its warnings and notices
   * for the league closed (#2032), as before per-kind providers: a sync that still reads it raises
   * again what is still true, and its errors cannot be open, since a switch waits on every one.
   * Answers which syncs read a provider now.
   */
  async selectSyncProviders(sportLeagueId: string, request: SyncProviderChangeRequest): Promise<SyncProvidersSelected> {
    // Held before the league is read (#3536), as a profile edit holds it (#3520): no Clutch Card is
    // made on it while the change takes away the player stats one needs, and the new provider's
    // player stats are not turned off meanwhile. The provider first (`architecture-rules.md` §5).
    let held = NO_UNFINISHED;
    if (mayWriteClutchCardSyncs(request)) {
      if (request.providerLeagueId !== null) await this.deps.clutchCards.holdStatsProviderOf(request.providerLeagueId);
      held = await this.deps.clutchCards.holdUnfinishedPlayerPickContests(sportLeagueId);
    }
    const sportLeague = await this.requireLeagueWithSyncs(sportLeagueId);
    const change = await this.syncProviderChangeOf(sportLeague, request, () => Promise.resolve(held));
    if (change.state !== SyncProviderChangeState.READY) {
      throw new SportCatalogError(
        `${sportLeague.name} cannot change the provider of ${change.syncKinds.join(', ')} yet: ${change.state === SyncProviderChangeState.CHECKING ? 'its re-map is still running' : change.blockers.join(', ')}${strandedText(change)}.`,
        'PROVIDER_SWITCH_NOT_READY',
        409,
        toProviderSwitchNotReadyDetails(change),
      );
    }
    await this.deps.sportLeagues.setSyncProviders(sportLeague.id, { syncKinds: change.syncKinds, providerLeagueId: request.providerLeagueId });
    if (change.providersLeft.length > 0) {
      const closed = await this.deps.findings.resolveOpenBelowError({ sportLeagueId, providers: change.providersLeft }, this.deps.now());
      this.deps.logger?.info({ sportLeagueId, providerIds: change.providersLeft.map((provider) => provider.id), closedFindings: closed }, 'A sport league no longer syncs from a provider');
    }
    this.deps.logger?.info({ sportLeagueId, syncKinds: change.syncKinds, providerLeagueId: request.providerLeagueId }, 'Set the provider of sport league syncs');
    return { covered: change.covered, uncovered: change.uncovered };
  }

  /**
   * What choosing a provider league for some of a sport league's syncs would do (#3288): the
   * preview `GET /sport-leagues/{id}/sync-providers/change` answers, and the one function the
   * change is refused by. 404 SPORT_LEAGUE_NOT_FOUND.
   */
  async previewSyncProviderChange(sportLeagueId: string, request: SyncProviderChangeRequest): Promise<SyncProviderChange> {
    // A preview writes nothing, so it reads the unfinished contests with no hold.
    return this.syncProviderChangeOf(await this.requireLeagueWithSyncs(sportLeagueId), request, () => this.deps.clutchCards.findUnfinishedPlayerPickContests([sportLeagueId]));
  }

  /**
   * The change, worked out once for its preview and for the change itself:
   * - which syncs it writes: those asked, or every sync the provider league offers (N3); turning
   *   off the events sync turns every sync off, since every other needs it;
   * - what it may not do, thrown: a provider league that is missing, of another sport or not running
   *   (404/422); a sync it does not offer (422 SYNC_KIND_NOT_OFFERED); another sync of a league with
   *   no events provider (409 SYNC_PROVIDER_EVENTS_REQUIRED, a rule of this method and not a
   *   database constraint: a document load and a sync both read rows it never sees half-written);
   *   an active league left with no events provider (409 SPORT_LEAGUE_NOT_SYNCED);
   * - where a switch from one provider league to another stands (#2032): it waits until the
   *   league's newest re-map onto the new one has finished and no ERROR finding of the league is
   *   open, since without the re-map the new provider's first roster sync would make a second
   *   Participant of every player; and a switch of the events sync may not leave a ranked pick'em
   *   not yet final waiting for a poll that never comes (#2567). Turning a sync on or off is no switch;
   * - whether it takes the Clutch Card away while one is not yet final (#3536, #3878): a change of the
   *   box scores sync to a provider that sends no player stats, or of the roster sync to a provider
   *   league that lists no players, a switch or a turn-off alike.
   *   `unfinishedPlayerPicks` reads the league's unfinished player-pick contests, held by a change
   *   that writes and read plainly by a preview;
   * - the standing admin overrides of the facts the switching syncs write, and what the first sync
   *   from the new provider does to each by its fact's policy. The new provider's values are not read
   *   here: that sync meets each override as any sync does.
   */
  private async syncProviderChangeOf(
    sportLeague: LeagueWithSyncs,
    request: SyncProviderChangeRequest,
    unfinishedPlayerPicks: () => Promise<UnfinishedPlayerPickContests>,
  ): Promise<SyncProviderChange> {
    const { providerLeagueId } = request;
    const kindOrder = Object.values(ProviderSyncKind);
    const asked = request.syncKinds === undefined ? null : kindOrder.filter((kind) => request.syncKinds?.includes(kind));
    let syncKinds: ProviderSyncKind[];
    let candidate: SyncProviderLeagueCandidate | null = null;
    if (providerLeagueId === null) {
      syncKinds = asked === null || asked.includes(ProviderSyncKind.EVENTS) ? kindOrder : asked;
    } else {
      candidate = await this.assertEventSyncFits(sportLeague, providerLeagueId);
      const [namesPositions, offersPlayerPicks] = await Promise.all([
        this.deps.definitionMappings.namesPosition(sportLeague.id, providerLeagueId),
        this.deps.templates.hasSetupPickingPlayers(sportLeague.id),
      ]);
      const offered = syncKindsOffered({ namesPositions, offersPlayerPicks });
      const notOffered = (asked ?? []).filter((kind) => !offered.includes(kind));
      if (notOffered.length > 0) {
        throw new SportCatalogError(`Provider league ${providerLeagueId} does not offer ${notOffered.join(', ')} for ${sportLeague.name}.`, 'SYNC_KIND_NOT_OFFERED', 422);
      }
      syncKinds = asked ?? offered;
    }
    const readsAfter = (kind: ProviderSyncKind) => (syncKinds.includes(kind) ? providerLeagueId !== null : syncProviderOf(sportLeague, kind) !== null);
    const covered = kindOrder.filter(readsAfter);
    const uncovered = kindOrder.filter((kind) => !readsAfter(kind));
    if (!readsAfter(ProviderSyncKind.EVENTS) && covered.length > 0) {
      throw new SportCatalogError(`${sportLeague.name} has no events provider, and its other syncs need one: choose its events provider first.`, 'SYNC_PROVIDER_EVENTS_REQUIRED', 422);
    }
    if (sportLeague.isActive) this.assertActiveLeagueSynced(sportLeague, { hasEvents: readsAfter(ProviderSyncKind.EVENTS) });
    const switching = providerLeagueId === null ? [] : syncKinds.filter((kind) => {
      const current = syncProviderOf(sportLeague, kind);
      return current !== null && current.providerLeagueId !== providerLeagueId;
    });
    const openErrorFindings = switching.length === 0 ? 0 : await this.deps.findings.countOpen({ sportLeagueId: sportLeague.id, severity: ProviderSyncFindingSeverity.ERROR });
    const standing = switching.length === 0 ? [] : await this.deps.overridePlaces.named(await this.deps.overrides.standingOverridesOfLeague(sportLeague.id, adminOverrideFactsWrittenBy(switching)));
    const remap = providerLeagueId === null || switching.length === 0 ? null : await this.deps.remapRuns.findLatestRemap(sportLeague.id, providerLeagueId);
    // The re-map reads the new feed's kickoffs only (#3288): what it found of each override it compared.
    const agreement = new Map((remap?.kickoffOverrides ?? []).map((kickoff) => [kickoff.adminOverrideId, kickoff.agrees]));
    const newProviderValueOf = (adminOverrideId: string): SyncSwitchNewProviderValue => {
      const agrees = agreement.get(adminOverrideId);
      if (agrees === undefined) return SyncSwitchNewProviderValue.NOT_READ;
      return agrees ? SyncSwitchNewProviderValue.AGREES : SyncSwitchNewProviderValue.DIFFERS;
    };
    const overrides = standing.map((override) => ({
      adminOverrideId: override.id,
      fact: override.fact,
      named: override.named,
      outcome: syncSwitchOutcomeOf(override.kind, override.fact),
      newProviderValue: newProviderValueOf(override.id),
    }));
    // A provider's warnings are the league's, not one provider league's: they close once a provider league
    // of it that a sync reads now is read by none after the change (another league of the same provider
    // included, since the old one raised them; the next sync of one still read raises its own again).
    const leaguesReadAfter = new Set(kindOrder.flatMap((kind) => (syncKinds.includes(kind) ? providerLeagueId ?? [] : syncProviderOf(sportLeague, kind)?.providerLeagueId ?? [])));
    const providersLeft = [...new Map(kindOrder.flatMap((kind) => {
      const now = syncProviderOf(sportLeague, kind);
      return now === null || leaguesReadAfter.has(now.providerLeagueId) ? [] : [[now.providerRowId, providerRowOf(now)] as const];
    })).values()];
    // The mapping the changed syncs read after: the chosen provider league's, or none.
    const mappingAfter = candidate === null ? null : { providerHasPlayerStats: candidate.provider.hasPlayerStats, providerLeagueListsPlayers: candidate.league.listsPlayers };
    const clutchCardSyncs = syncKinds.filter((kind) => CLUTCH_CARD_SYNCS.includes(kind)).map((syncKind) => ({ syncKind, mapping: mappingAfter }));
    const takesClutchCardAway = clutchCardSyncs.length > 0 && changeTakesClutchCardAway(sportLeague, { syncs: clutchCardSyncs });
    const strandedClutchCards = takesClutchCardAway ? await unfinishedPlayerPicks() : NO_UNFINISHED;
    const base = { syncKinds, switching, covered, uncovered, openErrorFindings, overrides, providersLeft, strandedClutchCards };
    if (providerLeagueId === null || switching.length === 0) {
      const blockers = strandedClutchCards.total > 0 ? [SyncProviderChangeBlocker.CLUTCH_CARD_RUNNING] : [];
      return { ...base, state: blockers.length === 0 ? SyncProviderChangeState.READY : SyncProviderChangeState.BLOCKED, blockers, strandedRankedContests: [], remapOffered: false };
    }
    const strandedRankedContests = switching.includes(ProviderSyncKind.EVENTS) ? await this.strandedRankedContests(sportLeague, providerLeagueId) : [];
    if (remap?.status === BackgroundJobStatus.QUEUED || remap?.status === BackgroundJobStatus.RUNNING) return { ...base, state: SyncProviderChangeState.CHECKING, blockers: [], strandedRankedContests, remapOffered: false };
    const blockers: SyncProviderChangeBlocker[] = [];
    if (remap?.status !== BackgroundJobStatus.SUCCEEDED) blockers.push(SyncProviderChangeBlocker.REMAP_NOT_FINISHED);
    if (openErrorFindings > 0) blockers.push(SyncProviderChangeBlocker.OPEN_ERROR_FINDINGS);
    if (strandedRankedContests.length > 0) blockers.push(SyncProviderChangeBlocker.RANKED_POLL_TOO_SHORT);
    if (strandedClutchCards.total > 0) blockers.push(SyncProviderChangeBlocker.CLUTCH_CARD_RUNNING);
    // A re-map maps the league to the provider league first when it is not yet (#3288), so one is offered either way.
    const readFromOne = new Set(switching.map((kind) => syncProviderOf(sportLeague, kind)?.id)).size === 1;
    const remapOffered = blockers.includes(SyncProviderChangeBlocker.REMAP_NOT_FINISHED) && readFromOne;
    return { ...base, state: blockers.length === 0 ? SyncProviderChangeState.READY : SyncProviderChangeState.BLOCKED, blockers, strandedRankedContests, remapOffered };
  }

  /**
   * The ranked pick'em contests not yet final that would be left waiting for a poll the provider
   * league cannot rank far enough (#2567): an open or live one's top N is locked, opening a set up
   * one does not check it again, and each of its weeks waits for that week's poll. After such a
   * switch to a smaller poll or none, the league's ranked templates need their top N cleared by a
   * root admin: contests made from them are refused until it is.
   */
  private async strandedRankedContests(sportLeague: Pick<SportLeague, 'id'>, providerLeagueId: string): Promise<UnfinishedRankedContest[]> {
    const ranked = await this.deps.rankedContests.findUnfinishedRankedContests(sportLeague.id);
    if (ranked.length === 0) return [];
    const pollRankCount = (await this.deps.providerPollSizes.findPollRankCounts([providerLeagueId])).get(providerLeagueId) ?? null;
    return ranked.filter((contest) => rankedTopNBeyondPoll(contest.rankedTopN, pollRankCount));
  }

  /**
   * Every active league is provider-synced; a league with no feed stays off (#2624). A save that
   * turns a league on needs its events provider, and a change that removes an active league's
   * events provider is refused: turn the league off first. Its callers ask only then: a save that
   * touches neither is left alone.
   */
  private assertActiveLeagueSynced(sportLeague: Pick<SportLeague, 'id' | 'name'>, after: { hasEvents: boolean }): void {
    if (after.hasEvents) return;
    this.deps.logger?.warn({ sportLeagueId: sportLeague.id }, 'Refused leaving an active sport league with no feed');
    throw new SportCatalogError(
      `${sportLeague.name} would be active with no feed. Choose its events provider to turn it on, or turn it off to stop its sync.`,
      'SPORT_LEAGUE_NOT_SYNCED',
      422,
    );
  }

  /**
   * Maps the league to a provider league a re-map is about to target, when it is not yet (#3288):
   * the first step of preparing a provider league for a league. Refused exactly as choosing that
   * provider league for a sync is, by the same check: 404 PROVIDER_LEAGUE_NOT_FOUND, 422
   * PROVIDER_SPORT_MISMATCH, 409 PROVIDER_NOT_RUNNING; a refusal maps nothing. Selects no sync.
   */
  async mapForRemap(sportLeague: Pick<SportLeague, 'id' | 'name' | 'sportId'>, providerLeagueId: string): Promise<void> {
    await this.assertEventSyncFits(sportLeague, providerLeagueId);
    await this.deps.sportLeagues.ensureMapping(sportLeague.id, providerLeagueId);
  }

  /** A provider league a sport league syncs from must exist, play the league's sport, and be running here. */
  private async assertEventSyncFits(sportLeague: Pick<SportLeague, 'id' | 'name' | 'sportId'>, providerLeagueId: string): Promise<SyncProviderLeagueCandidate> {
    const found = await this.deps.providers.findLeague(providerLeagueId);
    if (found === null) {
      throw new SportCatalogError(`Provider league ${providerLeagueId} was not found.`, 'PROVIDER_LEAGUE_NOT_FOUND', 404);
    }
    const sportRow = await this.deps.sports.findById(sportLeague.sportId);
    const refusal = this.syncRefusal(sportRow?.sport ?? null, found);
    if (refusal === 'PROVIDER_SPORT_MISMATCH') {
      throw new SportCatalogError(
        `${found.provider.name}'s ${found.league.code} plays ${found.league.sport}, so it cannot sync ${sportLeague.name}.`,
        'PROVIDER_SPORT_MISMATCH',
        422,
      );
    }
    if (refusal === 'PROVIDER_NOT_RUNNING') {
      throw new SportCatalogError(
        `${found.provider.name}'s ${found.league.code} is switched off or not running, so it cannot sync ${sportLeague.name}.`,
        'PROVIDER_NOT_RUNNING',
        422,
      );
    }
    return found;
  }

  /**
   * Why a provider league cannot sync the events of a league of `sport`, or null when it can: it
   * plays that sport, it and its provider are switched on, and its provider's adapter here reads it. One rule for the
   * write's refusal and the list a root admin picks from (#2064).
   */
  private syncRefusal(
    sport: Sport | null,
    found: SyncProviderLeagueCandidate,
  ): 'PROVIDER_SPORT_MISMATCH' | 'PROVIDER_NOT_RUNNING' | null {
    if (found.league.sport !== sport) return 'PROVIDER_SPORT_MISMATCH';
    if (!found.provider.isEnabled || !found.league.isEnabled || !this.deps.providers.hasReaderFor(found.provider.code, found.league.code)) return 'PROVIDER_NOT_RUNNING';
    return null;
  }

  /**
   * The provider leagues a sport league may sync from (#2064): those the write would accept, each
   * with its provider's name and whether a re-map may target it, by provider then league name.
   * 404 SPORT_LEAGUE_NOT_FOUND for an unknown sport league.
   */
  async listSyncableProviderLeagues(sportLeagueId: string): Promise<SyncableProviderLeague[]> {
    const sportLeague = await this.deps.sportLeagueSyncs.findSyncProvidersOf(sportLeagueId);
    if (sportLeague === null) {
      throw new SportCatalogError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    }
    const sport = (await this.deps.sports.findById(sportLeague.sportId))?.sport ?? null;
    // An unsynced league has nothing to switch from, so it re-maps onto none (PROVIDER_REMAP_NOT_A_SWITCH).
    const selectedId = syncProviderOf(sportLeague, ProviderSyncKind.EVENTS)?.providerLeagueId ?? null;
    return (await this.deps.providers.enabledLeagues())
      .filter((found) => this.syncRefusal(sport, found) === null)
      .map(({ provider, league }) => ({
        providerLeagueId: league.id,
        providerLeagueName: league.name,
        providerName: provider.name,
        remapTarget: isRemapTarget({ currentProviderLeagueId: selectedId, providerLeagueId: league.id }),
      }))
      .sort((left, right) => left.providerName.localeCompare(right.providerName) || left.providerLeagueName.localeCompare(right.providerLeagueName));
  }

  /**
   * Deletes a sport league nothing uses any more (#1400).
   * 404 SPORT_LEAGUE_NOT_FOUND; 409 SPORT_LEAGUE_IN_USE, naming what still uses it, while it has an
   * event, a contest setup, an event page offer, a league's cup, or a participant (#1853: a participant belongs to one sport league).
   */
  async deleteSportLeague(sportLeagueId: string): Promise<void> {
    const name = (await this.deps.sportLeagues.findNames([sportLeagueId])).get(sportLeagueId);
    if (name === undefined) throw sportLeagueNotFound(sportLeagueId);
    if (!(await this.deps.sportLeagues.lockForDelete(sportLeagueId))) throw sportLeagueNotFound(sportLeagueId);
    const uses = await this.usesOf(sportLeagueId);
    const inUse = describeSportLeagueUses(uses);
    if (inUse.length > 0) {
      this.deps.logger?.warn({
        action: 'sportLeagueService.deleteSportLeague.inUse',
        data: { sportLeagueId, ...uses },
      }, 'Refused to delete a sport league that is still in use');
      throw new SportCatalogError(
        `${name} still has ${inUse.join(', ')}, so it cannot be deleted.`,
        'SPORT_LEAGUE_IN_USE',
        409,
      );
    }
    await this.deps.overrides.deleteOfSportLeague(sportLeagueId);
    await this.deps.sportLeagues.delete(sportLeagueId);
    this.deps.logger?.info({ action: 'sportLeagueService.deleteSportLeague.success', data: { sportLeagueId } }, 'Deleted sport league');
  }

  /** What still uses the sport league, one count of each owner's, under the lock its delete takes. */
  private async usesOf(sportLeagueId: string): Promise<SportLeagueUses> {
    const [events, contestTemplateCount, eventPageCount, cupCount, participants] = await Promise.all([
      this.deps.sportEvents.countBySportLeagues([sportLeagueId]),
      this.deps.templates.countSetupsOfSportLeague(sportLeagueId),
      this.deps.eventPages.countOfSportLeague(sportLeagueId),
      this.deps.cups.countOfSportLeague(sportLeagueId),
      this.deps.participants.countBySportLeagues([sportLeagueId]),
    ]);
    return { sportEventCount: events.get(sportLeagueId) ?? 0, contestTemplateCount, eventPageCount, cupCount, participantCount: participants.get(sportLeagueId) ?? 0 };
  }

  /** 404 PLATFORM_SCORING_PROFILE_NOT_FOUND for a named scoring profile that does not exist; none (null or absent) is not looked up. */
  private async assertScoringProfileExists(platformScoringProfileId: string | null | undefined): Promise<void> {
    if (platformScoringProfileId === undefined || platformScoringProfileId === null) return;
    if (!(await this.deps.platformScoringProfiles.exists(platformScoringProfileId))) {
      throw new SportCatalogError(`Scoring profile ${platformScoringProfileId} was not found.`, 'PLATFORM_SCORING_PROFILE_NOT_FOUND', 404);
    }
  }
  /**
   * 404 PLATFORM_TIER_PROFILE_NOT_FOUND for a named player tier profile that does not exist; 422
   * PLAYER_TIER_PROFILE_NOT_BY_RATING for one whose first source is not RATING, since a player set
   * orders the players by their ratings (#2030). None (null or absent) is not looked up.
   */
  private async assertPlayerTierProfileFits(playerPlatformTierProfileId: string | null | undefined): Promise<void> {
    if (playerPlatformTierProfileId === undefined || playerPlatformTierProfileId === null) return;
    const profile = await this.deps.platformTierProfiles.findById(playerPlatformTierProfileId);
    if (profile === null) {
      throw new SportCatalogError(`Tier profile ${playerPlatformTierProfileId} was not found.`, 'PLATFORM_TIER_PROFILE_NOT_FOUND', 404);
    }
    const [firstSource] = profile.sources;
    if (firstSource !== FieldOrderBasis.RATING) {
      this.deps.logger?.warn({ playerPlatformTierProfileId, sources: profile.sources }, 'Refused a player tier profile that does not order by rating first');
      throw new SportCatalogError(`Tier profile ${playerPlatformTierProfileId} does not order players by rating first.`, 'PLAYER_TIER_PROFILE_NOT_BY_RATING', 422);
    }
  }
  private async assertRatingProfileExists(platformRatingProfileId: string | null | undefined): Promise<void> {
    if (platformRatingProfileId === undefined || platformRatingProfileId === null) return;
    if (!(await this.deps.platformRatingProfiles.exists(platformRatingProfileId))) {
      throw new SportCatalogError(`Rating profile ${platformRatingProfileId} was not found.`, 'PLATFORM_RATING_PROFILE_NOT_FOUND', 404);
    }
  }

  /**
   * Refuses (409 SPORT_LEAGUE_CLUTCH_CARD_RUNNING) an edit that takes the Clutch Card away
   * (`changeTakesClutchCardAway`) while the league has a player-pick contest not yet finished (#3520):
   * its next round could neither rate nor tier the league's players.
   */
  private assertClutchCardsKeepProfiles(
    sportLeague: LeagueWithSyncs,
    updates: Partial<Pick<SportLeague, (typeof CLUTCH_CARD_PROFILE_COLUMNS)[number]>>,
    unfinished: UnfinishedPlayerPickContests,
  ): void {
    if (unfinished.total === 0 || !changeTakesClutchCardAway(sportLeague, { profiles: updates })) return;
    this.deps.logger?.warn({ sportLeagueId: sportLeague.id, contestIds: unfinished.contests.map((contest) => contest.id), unfinishedTotal: unfinished.total }, 'Refused a sport league profile edit that would strand its running Clutch Cards');
    throw new SportCatalogError(
      `${sportLeague.name} would no longer offer the Clutch Card, which ${namedContests(unfinished)} still ${unfinished.total === 1 ? 'needs' : 'need'}: keep its scoring, rating and player tier profiles until those contests finish.`,
      'SPORT_LEAGUE_CLUTCH_CARD_RUNNING',
      409,
      toStrandedClutchCards(unfinished),
    );
  }

  /**
   * 404 PLATFORM_TIER_PROFILE_NOT_FOUND or PLATFORM_PRICING_PROFILE_NOT_FOUND for a named profile
   * that does not exist; 422 PROFILE_FIRST_SOURCES_DIFFER when the league's tier and pricing
   * profiles, as they would be after the update, start with different sources (#2160); 422
   * PLATFORM_TIER_PROFILE_TIER_TOO_SMALL for a tier profile `assertPlayoffTiersFilled` refuses.
   */
  private async assertProfilesFit(sportLeague: Pick<SportLeague, 'id' | 'name'>, ids: Partial<SportLeagueProfileIds>): Promise<void> {
    if (ids.platformTierProfileId === undefined && ids.platformPricingProfileId === undefined) return;
    const [platformTierProfile, platformPricingProfile] = await Promise.all([
      ids.platformTierProfileId === undefined
        ? this.deps.platformTierProfiles.findBySportLeague(sportLeague.id)
        : this.deps.platformTierProfiles.findById(ids.platformTierProfileId),
      ids.platformPricingProfileId === undefined
        ? this.deps.platformPricingProfiles.findBySportLeague(sportLeague.id)
        : this.deps.platformPricingProfiles.findById(ids.platformPricingProfileId),
    ]);
    if (platformTierProfile === null) {
      throw new SportCatalogError(`Tier profile ${ids.platformTierProfileId} was not found.`, 'PLATFORM_TIER_PROFILE_NOT_FOUND', 404);
    }
    if (platformPricingProfile === null) {
      throw new SportCatalogError(`Pricing profile ${ids.platformPricingProfileId} was not found.`, 'PLATFORM_PRICING_PROFILE_NOT_FOUND', 404);
    }
    const [tierFirst] = platformTierProfile.sources;
    const [pricingFirst] = platformPricingProfile.sources;
    if (tierFirst !== pricingFirst) {
      this.deps.logger?.warn({ sportLeagueId: sportLeague.id, platformTierProfileId: platformTierProfile.id, platformPricingProfileId: platformPricingProfile.id, tierFirst, pricingFirst }, 'Refused sport league profiles that start with different sources');
      throw new SportCatalogError(
        `Tier profile ${platformTierProfile.name} starts with ${tierFirst} and pricing profile ${platformPricingProfile.name} starts with ${pricingFirst}. A league's two profiles start with the same source.`,
        'PROFILE_FIRST_SOURCES_DIFFER',
        422,
      );
    }
    if (ids.platformTierProfileId !== undefined) await this.assertPlayoffTiersFilled(sportLeague, platformTierProfile);
  }

  /**
   * 409 PLATFORM_TIER_PROFILE_TIER_TOO_SMALL when the tier profile would leave a tier of one of the
   * league's team playoffs with a tiered setup below `PLAYOFF_TIER_TEAMS_MIN` teams, every seat of
   * its field filled (#4367). A profile is never edited once made, so naming one is the only way in.
   */
  private async assertPlayoffTiersFilled(sportLeague: Pick<SportLeague, 'id' | 'name'>, platformTierProfile: PlatformTierProfile): Promise<void> {
    const slotDefinitionIds = await this.deps.templates.findSlotDefinitionIdsOfTieredSetups(sportLeague.id);
    const seatsByCompetition = await this.deps.bracketSeats.findPublishedSeatsOfCompetitions(slotDefinitionIds);
    for (const seats of seatsByCompetition.values()) {
      const thin = findThinPlayoffTier(platformTierProfile, seats);
      if (thin === null) continue;
      this.deps.logger?.warn({ sportLeagueId: sportLeague.id, platformTierProfileId: platformTierProfile.id, ...thin }, 'Refused a tier profile that leaves a playoff tier with too few teams');
      throw new SportCatalogError(
        `A playoff tier holds at least ${PLAYOFF_TIER_TEAMS_MIN} teams; tier profile ${platformTierProfile.name} would leave tier ${thin.tierNumber} of ${sportLeague.name}'s playoff with ${thin.teamCount}.`,
        'PLATFORM_TIER_PROFILE_TIER_TOO_SMALL',
        422,
        { ...thin, minTeamCount: PLAYOFF_TIER_TEAMS_MIN },
      );
    }
  }

  /** The league's participants, best rank first. 404 SPORT_LEAGUE_NOT_FOUND for an unknown sport league. */
  async listParticipants(sportLeagueId: string): Promise<SportLeagueParticipant[]> {
    await this.requireSportLeague(sportLeagueId);
    return this.deps.participants.findBySportLeague(sportLeagueId);
  }

  /**
   * A root admin's new rankings for a sport league's participants, all or none; answers the
   * league's participants, best rank first.
   */
  async updateRankings(
    sportLeagueId: string,
    rankings: readonly ParticipantRanking[],
  ): Promise<SportLeagueParticipant[]> {
    await this.requireSportLeague(sportLeagueId);
    await this.deps.participants.updateRankings(sportLeagueId, rankings);
    return this.deps.participants.findBySportLeague(sportLeagueId);
  }

  /** 404 SPORT_LEAGUE_NOT_FOUND for an unknown sport league. */
  private async requireSportLeague(sportLeagueId: string): Promise<void> {
    if (!(await this.deps.sportLeagues.existsById(sportLeagueId))) throw sportLeagueNotFound(sportLeagueId);
  }

  /** The league's settings with the provider each of its syncs reads, for a change of either; 404 SPORT_LEAGUE_NOT_FOUND. */
  private async requireLeagueWithSyncs(sportLeagueId: string): Promise<LeagueWithSyncs> {
    const settings = await this.deps.sportLeagues.findSettings(sportLeagueId);
    const syncs = settings === null ? null : await this.deps.sportLeagueSyncs.findSyncProvidersOf(sportLeagueId);
    if (settings === null || syncs === null) throw sportLeagueNotFound(sportLeagueId);
    return { ...settings, syncProviders: syncs.syncProviders };
  }

  private async summarize(sportLeagues: SportLeague[]): Promise<SportLeagueSummary[]> {
    const ids = sportLeagues.map((sportLeague) => sportLeague.id);
    const [sportRows, synced, participantCounts, eventCounts, offered] = await Promise.all([
      this.deps.sports.findAll(),
      this.deps.sportLeagueSyncs.findSyncProviders(ids),
      this.deps.participants.countBySportLeagues(ids),
      this.deps.sportEvents.countBySportLeagues(ids),
      this.deps.templates.findContestTypesOfSetups(ids),
    ]);
    const sportsById = new Map(sportRows.map((sportRow) => [sportRow.id, sportRow]));
    const syncProvidersOf = new Map(synced.map((league) => [league.id, league.syncProviders]));
    return sportLeagues.map((sportLeague) => {
      const sportRow = requireSportOf(sportsById, sportLeague);
      return {
        ...sportLeague,
        syncProviders: syncProvidersOf.get(sportLeague.id) ?? [],
        sport: sportRow.sport,
        sportUrlSegment: sportRow.urlSegment,
        sportDisplayOrder: sportRow.displayOrder,
        participantCount: participantCounts.get(sportLeague.id) ?? 0,
        sportEventCount: eventCounts.get(sportLeague.id) ?? 0,
        contestTypes: (offered.get(sportLeague.id) ?? []).map((definition) => definition.code),
      };
    });
  }
}

/** A sport league's sport, read from its sport row; every sport league has one (a foreign key). */
function requireSportOf(sportsById: ReadonlyMap<string, SportConfig>, sportLeague: SportLeague): SportConfig {
  const sportRow = sportsById.get(sportLeague.sportId);
  if (sportRow === undefined) {
    throw new Error(`No Sport row exists for sport league ${sportLeague.id}.`);
  }
  return sportRow;
}

function sportLeagueNotFound(sportLeagueId: string): SportCatalogError {
  return new SportCatalogError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
}

/** What a refusal names: "2 events, 1 contest setup". Empty when nothing uses the sport league. */
export function describeSportLeagueUses(uses: SportLeagueUses): string[] {
  const counted = (count: number, one: string, many: string) => (count === 0 ? [] : [`${count} ${count === 1 ? one : many}`]);
  return [
    ...counted(uses.sportEventCount, 'event', 'events'),
    ...counted(uses.contestTemplateCount, 'contest setup', 'contest setups'),
    ...counted(uses.eventPageCount, 'event page', 'event pages'),
    ...counted(uses.cupCount, 'league cup', 'league cups'),
    ...counted(uses.participantCount, 'participant', 'participants'),
  ];
}

