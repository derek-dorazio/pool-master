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
  ContestConfigTemplateRepository,
  ParticipantRepository,
  PlatformPricingProfileRepository,
  PlatformRatingProfileRepository,
  PlatformScoringProfileRepository,
  SportEventRepository,
  SportLeagueRepository,
  SportLeagueSeasonRepository,
  SportLeagueUpdate,
  SportLeagueUses,
  SportRepository,
  PlatformTierProfileRepository,
  ProviderRemapRepository,
  ProviderSyncFindingRepository,
  PollRankReader,
} from '@poolmaster/shared/db';
import {
  BackgroundJobStatus,
  FieldOrderBasis,
  ProviderSyncFindingSeverity,
  rankedTopNBeyondPoll,
  type Participant,
  type ProviderCode,
  type ProviderLeagueSettings,
  type ProviderSettings,
  type ContestType,
  type Sport,
  type SportConfig,
  type SportLeague,
  type SportLeagueSeasonSlot,
} from '@poolmaster/shared/domain';
import { SportCatalogError } from './errors';
import { requireSport } from './sport-row';
import { isRemapTarget } from '../ingestion/remap/remap-target';

/** A sport league with its sport and the two counts its list is read for. */
export interface SportLeagueSummary extends SportLeague {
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

/**
 * The platform's sport league order, wherever sport leagues are listed together: by their sport's
 * display order, then the league's own display order within its sport (unordered ones after), then
 * by name (#3140).
 */
function compareSportLeagues(
  left: Pick<SportLeagueSummary, 'sportDisplayOrder' | 'displayOrder' | 'name'>,
  right: Pick<SportLeagueSummary, 'sportDisplayOrder' | 'displayOrder' | 'name'>,
): number {
  return left.sportDisplayOrder - right.sportDisplayOrder
    || (left.displayOrder ?? Number.MAX_SAFE_INTEGER) - (right.displayOrder ?? Number.MAX_SAFE_INTEGER)
    || left.name.localeCompare(right.name);
}

/** The contest types a sport offers (#2020): every type any of its active sport leagues offers. */
export interface SportContestTypes {
  sport: Sport;
  contestTypes: ContestType[];
  /** Whether a contest can be made in the sport: one of its sport leagues is on (#1812, #2169). */
  isOffered: boolean;
}

/**
 * Each sport among `sportLeagues`, in the sports' display order, with the contest types its active
 * sport leagues offer: the leagues in their display order (unordered ones after, by name), each
 * league's types in its own template order, each type once (#2020). A sport whose leagues offer
 * none, or are all switched off, has an empty list; a sport is offered while any of its leagues is on.
 */
export function sportContestTypesOf(sportLeagues: readonly SportLeagueSummary[]): SportContestTypes[] {
  const leagues = [...sportLeagues].sort(compareSportLeagues);
  const bySport = new Map<Sport, { contestTypes: Set<ContestType>; isOffered: boolean }>();
  for (const sportLeague of leagues) {
    const offer = bySport.get(sportLeague.sport) ?? { contestTypes: new Set<ContestType>(), isOffered: false };
    if (sportLeague.isActive) {
      sportLeague.contestTypes.forEach((contestType) => offer.contestTypes.add(contestType));
      offer.isOffered = true;
    }
    bySport.set(sportLeague.sport, offer);
  }
  return [...bySport.entries()].map(([sport, offer]) => ({ sport, contestTypes: [...offer.contestTypes], isOffered: offer.isOffered }));
}

/**
 * The providers as far as a sport league's event sync needs them (#1997): a provider league by id
 * with its provider (the `ProviderSettingsStore`), and whether that provider is running here and
 * reads that league (the app's `ProviderRegistry`, by Provider code, #2073).
 */
export interface SportDataProviderLookup {
  /** Every provider league, each with its provider (#2064). */
  allLeagues(): Array<{ provider: Pick<ProviderSettings, 'id' | 'code' | 'name' | 'isEnabled'>; league: Pick<ProviderLeagueSettings, 'id' | 'name' | 'sport' | 'isEnabled' | 'code'> }>;
  findLeague(providerLeagueId: string): { provider: Pick<ProviderSettings, 'id' | 'code' | 'name' | 'isEnabled'>; league: Pick<ProviderLeagueSettings, 'sport' | 'isEnabled' | 'code'> } | undefined;
  /**
   * The same, for a request that names a provider league to sync from: one the rows held lack is
   * looked for once more in rows read again, so a league another task just added is found (#3282).
   */
  findLeagueLookingAgain(providerLeagueId: string): Promise<ReturnType<SportDataProviderLookup['findLeague']>>;
  /** Whether the Provider's adapter is running here and reads its league with this code. */
  readsLeague(providerCode: ProviderCode, providerLeagueCode: string): boolean;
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

export interface SportLeagueServiceDeps {
  sports: SportRepository;
  sportLeagues: SportLeagueRepository;
  sportEvents: SportEventRepository;
  participants: ParticipantRepository;
  /** Which contest types each sport league's active templates offer (#2020). */
  templates: Pick<ContestConfigTemplateRepository, 'findOfferedContestTypes'>;
  /** Whether this environment allows made-up test data (`allowsTestData`, #3282). */
  allowsTestData: boolean;
  /** Where a labelled test slot is added (#2004) and removed (#2075). */
  seasons: Pick<SportLeagueSeasonRepository, 'createTestSlot' | 'findSlot'>;
  /** Which providers can sync a sport league's events (domain-model-concepts §1 *The sync owns events*). */
  providers: SportDataProviderLookup;
  /** The profiles a sport league names one of each (#1844). */
  platformTierProfiles: Pick<PlatformTierProfileRepository, 'findById' | 'findBySportLeague'>;
  platformPricingProfiles: Pick<PlatformPricingProfileRepository, 'findById' | 'findBySportLeague'>;
  /** The scoring profile a sport league may name (#2027). */
  platformScoringProfiles: Pick<PlatformScoringProfileRepository, 'exists'>;
  platformRatingProfiles: Pick<PlatformRatingProfileRepository, 'exists'>;
  /** The open ERROR findings that hold a provider switch back (#2032). */
  findings: Pick<ProviderSyncFindingRepository, 'countOpen' | 'resolveOpenBelowError'>;
  /** The re-map onto the provider league a switch waits to have finished, and the provider leagues a re-map may target (#2032). */
  remapRuns: Pick<ProviderRemapRepository, 'findLatestRemapStatus' | 'findMappedProviderLeagueIds'>;
  /** The poll a switch's provider league sends, and the open ranked pick'em contests that wait on one (#2567). */
  polls: Pick<PollRankReader, 'findPollRankCountOfProviderLeague' | 'findUnfinishedRankedContests'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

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
   * In the platform's sport league order (`compareSportLeagues`), so no client re-sorts it (#3140).
   */
  async listSportLeagues(filters: { sport?: Sport } = {}): Promise<SportLeagueSummary[]> {
    const sportId = filters.sport ? (await requireSport(this.deps.sports, filters.sport)).id : undefined;
    const summaries = await this.summarize(await this.deps.sportLeagues.findAll({ sportId }));
    return summaries.sort(compareSportLeagues);
  }

  async getSportLeague(sportLeagueId: string): Promise<SportLeagueSummary | null> {
    const sportLeague = await this.deps.sportLeagues.findById(sportLeagueId);
    return sportLeague ? (await this.summarize([sportLeague]))[0] : null;
  }

  /**
   * A labelled test slot of one of the league's slot definitions, in its current Season (#2004,
   * plan §2): QA's test events are made on these, and the sync never reads or writes them. 404
   * SPORT_LEAGUE_NOT_FOUND, SLOT_DEFINITION_NOT_FOUND; 422 SPORT_LEAGUE_HAS_NO_SEASON,
   * TEST_SLOT_ENDS_BEFORE_START, SLOT_COMPETITION_NOT_IN_SEASON; 409 TEST_SLOT_LABEL_TAKEN; 403
   * TEST_DATA_NOT_ALLOWED in an environment that allows no test data (#3282), where nothing is made.
   */
  async createTestSlot(
    sportLeagueId: string,
    input: { slotDefinitionId: string; label: string; startsAt: Date; endsAt: Date | null },
  ): Promise<SportLeagueSeasonSlot> {
    if (!this.deps.allowsTestData) {
      this.deps.logger?.warn({ action: 'sportLeagues.testSlotRefused', sportLeagueId }, 'Refused to make a test slot where test data is not allowed');
      throw new SportCatalogError('This environment allows no test data, so no test slot can be made here.', 'TEST_DATA_NOT_ALLOWED', 403);
    }
    const sportLeague = await this.deps.sportLeagues.findById(sportLeagueId);
    if (!sportLeague) throw new SportCatalogError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    if (sportLeague.currentSeasonId === null) {
      throw new SportCatalogError(`${sportLeague.name} has no current Season.`, 'SPORT_LEAGUE_HAS_NO_SEASON', 422);
    }
    if (input.endsAt !== null && input.endsAt.getTime() <= input.startsAt.getTime()) {
      throw new SportCatalogError('A test slot must end after it starts.', 'TEST_SLOT_ENDS_BEFORE_START', 422);
    }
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
   */
  async deleteTestSlot(sportLeagueId: string, seasonSlotId: string): Promise<void> {
    const found = await this.deps.seasons.findSlot(seasonSlotId);
    if (found === null || found.sportLeagueId !== sportLeagueId) {
      throw new SportCatalogError(`Season slot ${seasonSlotId} is not one of sport league ${sportLeagueId}'s.`, 'SEASON_SLOT_NOT_FOUND', 404);
    }
    if (!found.slot.isTestData) {
      throw new SportCatalogError('Only a test slot can be removed; the sync keeps every other.', 'SEASON_SLOT_NOT_TEST', 422);
    }
    if (found.sportEventId !== null) {
      const contests = (await this.deps.sportEvents.countContests([found.sportEventId])).get(found.sportEventId) ?? 0;
      if (contests > 0) {
        throw new SportCatalogError(`The test slot's event has ${contests} contest(s); remove them first.`, 'EVENT_HAS_CONTESTS', 409);
      }
    }
    const testParticipants = await this.deps.sportEvents.deleteTestSlot(seasonSlotId, found.sportEventId);
    this.deps.logger?.info({ sportLeagueId, seasonSlotId, sportEventId: found.sportEventId, testParticipants }, 'Removed test slot');
  }

  /**
   * 404 SPORT_LEAGUE_NOT_FOUND for an unknown sport league. Its current Season is never set here:
   * the daily recompute sets it (#2003).
   *
   * `syncProviderLeagueId` turns the league's event sync on with a provider league, mapping the
   * league to it when it is not yet, or off with null (domain-model-concepts §1 *The sync owns events*, #1997): 404
   * PROVIDER_LEAGUE_NOT_FOUND for one that does not exist, 422 PROVIDER_SPORT_MISMATCH for one of
   * another sport, and 422 PROVIDER_NOT_FOUND while it or its provider is switched off or not
   * running here.
   *
   * `platformTierProfileId` and `platformPricingProfileId` pick the league's profiles (#1844): 404
   * PLATFORM_TIER_PROFILE_NOT_FOUND or PLATFORM_PRICING_PROFILE_NOT_FOUND for one that does not exist,
   * 422 PROFILE_FIRST_SOURCES_DIFFER when the two profiles the league would have start with
   * different sources (#2160). An event
   * already made keeps its tiers; its next auto-tiering and a never-priced field's next pricing
   * read the new profile.
   */
  async updateSportLeague(
    sportLeagueId: string,
    updates: Pick<SportLeagueUpdate, 'name' | 'isActive' | 'syncProviderLeagueId' | 'autoReleaseDaysBeforeStart' | 'platformTierProfileId' | 'platformPricingProfileId' | 'platformScoringProfileId' | 'platformRatingProfileId' | 'playerPlatformTierProfileId'>
  ): Promise<SportLeagueSummary> {
    const sportLeague = await this.requireSportLeague(sportLeagueId);
    this.assertActiveLeagueSynced(sportLeague, updates);
    await this.assertEventSyncFits(sportLeague, updates);
    const switchedAwayFrom = await this.assertSwitchReady(sportLeague, updates);
    await this.assertProfilesFit(sportLeagueId, updates);
    await this.assertScoringProfileExists(updates.platformScoringProfileId);
    await this.assertRatingProfileExists(updates.platformRatingProfileId);
    await this.assertPlayerTierProfileFits(updates.playerPlatformTierProfileId);
    const updated = await this.deps.sportLeagues.update(sportLeagueId, {
      name: updates.name,
      isActive: updates.isActive,
      syncProviderLeagueId: updates.syncProviderLeagueId,
      autoReleaseDaysBeforeStart: updates.autoReleaseDaysBeforeStart,
      platformTierProfileId: updates.platformTierProfileId,
      platformPricingProfileId: updates.platformPricingProfileId,
      platformScoringProfileId: updates.platformScoringProfileId,
      platformRatingProfileId: updates.platformRatingProfileId,
      playerPlatformTierProfileId: updates.playerPlatformTierProfileId,
    });
    if (switchedAwayFrom !== null) {
      // Nothing syncs the old feed for the league any more (#2032): its warnings and notices close.
      // Its errors cannot be open, since the switch waits on every one.
      const closed = await this.deps.findings.resolveOpenBelowError({ sportLeagueId, providerId: switchedAwayFrom }, this.deps.now());
      this.deps.logger?.info({ sportLeagueId, syncProviderLeagueId: updates.syncProviderLeagueId, closedFindings: closed }, 'Switched a sport league\'s provider league');
    }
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
    if (updates.playerPlatformTierProfileId !== undefined && updates.playerPlatformTierProfileId !== sportLeague.playerPlatformTierProfileId) {
      this.deps.logger?.info({ sportLeagueId, playerPlatformTierProfileId: updates.playerPlatformTierProfileId }, 'Set sport league player tier profile');
    }
    if (updates.syncProviderLeagueId !== undefined && updates.syncProviderLeagueId !== (sportLeague.selectedProviderMapping?.providerLeagueId ?? null)) {
      this.deps.logger?.info({ sportLeagueId, syncProviderLeagueId: updates.syncProviderLeagueId }, 'Set sport league event sync');
    }
    if (updates.autoReleaseDaysBeforeStart !== undefined && updates.autoReleaseDaysBeforeStart !== sportLeague.autoReleaseDaysBeforeStart) {
      this.deps.logger?.info({ sportLeagueId, autoReleaseDaysBeforeStart: updates.autoReleaseDaysBeforeStart }, 'Set sport league automatic release window');
    }
    return (await this.summarize([updated]))[0];
  }

  /**
   * A switch from one provider league to another (#2032) waits until the league's newest re-map
   * onto it has finished and no ERROR finding of the league is open: add the new mapping, run
   * re-mapping, clear what it raises, then select. Without the re-map, the new provider's first
   * roster sync would make a second Participant of every player. Turning the sync on for the first
   * time, or off, is no switch. Nor may it leave a ranked pick'em that is not yet final waiting for a
   * poll that never comes (#2567): the new provider league's poll must rank at least each one's top
   * N. After such a switch to a smaller poll or none, the league's ranked templates need their top N
   * cleared by a root admin: contests made from them are refused until it is.
   * Returns the Provider row switched away from, or null for no switch.
   */
  private async assertSwitchReady(sportLeague: SportLeague, updates: Pick<SportLeagueUpdate, 'syncProviderLeagueId'>): Promise<string | null> {
    const current = sportLeague.selectedProviderMapping?.providerLeagueId ?? null;
    const next = updates.syncProviderLeagueId;
    if (next === undefined || next === null || current === null || next === current) return null;
    const remap = await this.deps.remapRuns.findLatestRemapStatus(sportLeague.id, next);
    if (remap !== BackgroundJobStatus.SUCCEEDED) {
      throw new SportCatalogError(
        `${sportLeague.name} has no finished re-mapping onto provider league ${next}; run re-mapping and let it finish before switching its provider.`,
        'PROVIDER_SWITCH_NOT_READY',
        409,
      );
    }
    const openErrors = await this.deps.findings.countOpen({ sportLeagueId: sportLeague.id, severity: ProviderSyncFindingSeverity.ERROR });
    if (openErrors > 0) {
      throw new SportCatalogError(
        `${sportLeague.name} has ${openErrors} open ERROR finding(s); resolve or waive them before switching its provider.`,
        'PROVIDER_SWITCH_NOT_READY',
        409,
      );
    }
    await this.assertRankedContestsKeepTheirPoll(sportLeague, next);
    return this.deps.providers.findLeague(current)?.provider.id ?? null;
  }

  /**
   * A ranked pick'em not yet final keeps its top N (an open or live one's is locked, and opening a
   * set up one does not check it again), and each of its weeks waits for that week's poll; a provider league whose poll is missing or ranks fewer teams would leave its later weeks
   * waiting for good (#2567).
   */
  private async assertRankedContestsKeepTheirPoll(sportLeague: SportLeague, providerLeagueId: string): Promise<void> {
    const ranked = await this.deps.polls.findUnfinishedRankedContests(sportLeague.id);
    if (ranked.length === 0) return;
    const pollRankCount = await this.deps.polls.findPollRankCountOfProviderLeague(providerLeagueId);
    const stranded = ranked.filter((contest) => rankedTopNBeyondPoll(contest.rankedTopN, pollRankCount));
    if (stranded.length === 0) return;
    throw new SportCatalogError(
      `${sportLeague.name} has ranked pick'em contests not yet final that provider league ${providerLeagueId}'s poll cannot cover: ${stranded.map((contest) => `${contest.name} (top ${contest.rankedTopN})`).join(', ')}; let them finish, or clear the top N of any still set up, before switching its provider.`,
      'PROVIDER_SWITCH_NOT_READY',
      409,
    );
  }

  /**
   * Every active league is provider-synced; a league with no feed stays off (#2624). A save that
   * turns a league on needs its feed, chosen already or in the same save, and a save that turns
   * an active league's sync off must turn the league off with it. A save that touches neither
   * is left alone.
   */
  private assertActiveLeagueSynced(
    sportLeague: SportLeague,
    updates: Pick<SportLeagueUpdate, 'isActive' | 'syncProviderLeagueId'>,
  ): void {
    const active = updates.isActive ?? sportLeague.isActive;
    const synced = updates.syncProviderLeagueId === undefined ? sportLeague.selectedProviderMapping !== null : updates.syncProviderLeagueId !== null;
    const touched = updates.isActive === true || updates.syncProviderLeagueId === null;
    if (!touched || !active || synced) return;
    this.deps.logger?.warn({ sportLeagueId: sportLeague.id, updates: { isActive: updates.isActive, syncProviderLeagueId: updates.syncProviderLeagueId } }, 'Refused leaving an active sport league with no feed');
    throw new SportCatalogError(
      `${sportLeague.name} would be active with no feed. Choose its provider league to turn it on, or turn it off to stop its sync.`,
      'SPORT_LEAGUE_NOT_SYNCED',
      422,
    );
  }

  /** A provider league a sport league syncs from must exist, play the league's sport, and be running here. */
  private async assertEventSyncFits(
    sportLeague: SportLeague,
    updates: Pick<SportLeagueUpdate, 'syncProviderLeagueId'>,
  ): Promise<void> {
    const providerLeagueId = updates.syncProviderLeagueId;
    if (providerLeagueId === undefined || providerLeagueId === null) return;
    const found = await this.deps.providers.findLeagueLookingAgain(providerLeagueId);
    if (found === undefined) {
      throw new SportCatalogError(`Provider league ${providerLeagueId} was not found.`, 'PROVIDER_LEAGUE_NOT_FOUND', 404);
    }
    const sportRow = await this.deps.sports.findById(sportLeague.sportId);
    const refusal = this.syncRefusal(sportRow?.sport ?? null, found);
    if (refusal === 'PROVIDER_SPORT_MISMATCH') {
      throw new SportCatalogError(
        `${found.provider.name}'s ${found.league.code} plays ${found.league.sport}, so it cannot sync ${sportLeague.name}'s events.`,
        'PROVIDER_SPORT_MISMATCH',
        422,
      );
    }
    if (refusal === 'PROVIDER_NOT_FOUND') {
      throw new SportCatalogError(
        `${found.provider.name}'s ${found.league.code} is switched off or not running, so it cannot sync ${sportLeague.name}'s events.`,
        'PROVIDER_NOT_FOUND',
        422,
      );
    }
  }

  /**
   * Why a provider league cannot sync the events of a league of `sport`, or null when it can: it
   * plays that sport, and it and its provider are switched on and running here. One rule for the
   * write's refusal and the list a root admin picks from (#2064).
   */
  private syncRefusal(
    sport: Sport | null,
    found: NonNullable<ReturnType<SportDataProviderLookup['findLeague']>>,
  ): 'PROVIDER_SPORT_MISMATCH' | 'PROVIDER_NOT_FOUND' | null {
    if (found.league.sport !== sport) return 'PROVIDER_SPORT_MISMATCH';
    if (!found.provider.isEnabled || !found.league.isEnabled || !this.deps.providers.readsLeague(found.provider.code, found.league.code)) return 'PROVIDER_NOT_FOUND';
    return null;
  }

  /**
   * The provider leagues a sport league may sync from (#2064): those the write would accept, each
   * with its provider's name and whether a re-map may target it, by provider then league name.
   * 404 SPORT_LEAGUE_NOT_FOUND for an unknown sport league.
   */
  async listSyncableProviderLeagues(sportLeagueId: string): Promise<SyncableProviderLeague[]> {
    const sportLeague = await this.deps.sportLeagues.findById(sportLeagueId);
    if (sportLeague === null) {
      throw new SportCatalogError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    }
    const sport = (await this.deps.sports.findById(sportLeague.sportId))?.sport ?? null;
    const selectedId = sportLeague.selectedProviderMapping?.providerLeagueId ?? null;
    // An unsynced league has nothing to switch from, so it re-maps onto none (PROVIDER_REMAP_NOT_A_SWITCH).
    const mapped = new Set(selectedId === null ? [] : await this.deps.remapRuns.findMappedProviderLeagueIds(sportLeague.id));
    return this.deps.providers.allLeagues()
      .filter((found) => this.syncRefusal(sport, found) === null)
      .map(({ provider, league }) => ({
        providerLeagueId: league.id,
        providerLeagueName: league.name,
        providerName: provider.name,
        remapTarget: isRemapTarget({ selectedProviderLeagueId: selectedId, providerLeagueId: league.id, mapped: mapped.has(league.id) }),
      }))
      .sort((left, right) => left.providerName.localeCompare(right.providerName) || left.providerLeagueName.localeCompare(right.providerLeagueName));
  }

  /**
   * Deletes a sport league nothing uses any more (#1400).
   * 404 SPORT_LEAGUE_NOT_FOUND; 409 SPORT_LEAGUE_IN_USE, naming what still uses it, while it has an
   * event, a contest setup, an event page offer, a league's cup, or a participant (#1853: a participant belongs to one sport league).
   */
  async deleteSportLeague(sportLeagueId: string): Promise<void> {
    const sportLeague = await this.requireSportLeague(sportLeagueId);
    const uses = await this.deps.sportLeagues.deleteUnlessUsed(sportLeagueId);
    if (uses === null) throw sportLeagueNotFound(sportLeagueId);
    const inUse = describeSportLeagueUses(uses);
    if (inUse.length > 0) {
      this.deps.logger?.warn({
        action: 'sportLeagueService.deleteSportLeague.inUse',
        data: { sportLeagueId, ...uses },
      }, 'Refused to delete a sport league that is still in use');
      throw new SportCatalogError(
        `${sportLeague.name} still has ${inUse.join(', ')}, so it cannot be deleted.`,
        'SPORT_LEAGUE_IN_USE',
        409,
      );
    }
    this.deps.logger?.info({ action: 'sportLeagueService.deleteSportLeague.success', data: { sportLeagueId } }, 'Deleted sport league');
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
   * 404 PLATFORM_TIER_PROFILE_NOT_FOUND or PLATFORM_PRICING_PROFILE_NOT_FOUND for a named profile
   * that does not exist; 422 PROFILE_FIRST_SOURCES_DIFFER when the league's tier and pricing
   * profiles, as they would be after the update, start with different sources (#2160).
   */
  private async assertProfilesFit(sportLeagueId: string, ids: Partial<SportLeagueProfileIds>): Promise<void> {
    if (ids.platformTierProfileId === undefined && ids.platformPricingProfileId === undefined) return;
    const [platformTierProfile, platformPricingProfile] = await Promise.all([
      ids.platformTierProfileId === undefined
        ? this.deps.platformTierProfiles.findBySportLeague(sportLeagueId)
        : this.deps.platformTierProfiles.findById(ids.platformTierProfileId),
      ids.platformPricingProfileId === undefined
        ? this.deps.platformPricingProfiles.findBySportLeague(sportLeagueId)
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
      this.deps.logger?.warn({ sportLeagueId, platformTierProfileId: platformTierProfile.id, platformPricingProfileId: platformPricingProfile.id, tierFirst, pricingFirst }, 'Refused sport league profiles that start with different sources');
      throw new SportCatalogError(
        `Tier profile ${platformTierProfile.name} starts with ${tierFirst} and pricing profile ${platformPricingProfile.name} starts with ${pricingFirst}. A league's two profiles start with the same source.`,
        'PROFILE_FIRST_SOURCES_DIFFER',
        422,
      );
    }
  }

  /** The league's roster, best rank first: no test participant is on it (#2096). 404 SPORT_LEAGUE_NOT_FOUND for an unknown sport league. */
  async listParticipants(sportLeagueId: string): Promise<Participant[]> {
    await this.requireSportLeague(sportLeagueId);
    return this.deps.participants.findBySportLeague(sportLeagueId);
  }

  /** The league's test participants, the only ones a test event's field takes (#2096). */
  async listTestParticipants(sportLeagueId: string): Promise<Participant[]> {
    await this.requireSportLeague(sportLeagueId);
    return this.deps.participants.findBySportLeague(sportLeagueId, true);
  }

  async updateRankings(
    sportLeagueId: string,
    rankings: readonly ParticipantRanking[],
  ): Promise<Participant[]> {
    await this.requireSportLeague(sportLeagueId);
    await this.deps.participants.updateRankings(sportLeagueId, rankings);
    return this.deps.participants.findBySportLeague(sportLeagueId);
  }

  private async requireSportLeague(sportLeagueId: string): Promise<SportLeague> {
    const sportLeague = await this.deps.sportLeagues.findById(sportLeagueId);
    if (!sportLeague) throw sportLeagueNotFound(sportLeagueId);
    return sportLeague;
  }

  private async summarize(sportLeagues: SportLeague[]): Promise<SportLeagueSummary[]> {
    const ids = sportLeagues.map((sportLeague) => sportLeague.id);
    const [sportRows, participantCounts, eventCounts, offered] = await Promise.all([
      this.deps.sports.findAll(),
      this.deps.participants.countBySportLeagues(ids),
      this.deps.sportEvents.countBySportLeagues(ids),
      this.deps.templates.findOfferedContestTypes(ids),
    ]);
    const sportsById = new Map(sportRows.map((sportRow) => [sportRow.id, sportRow]));
    return sportLeagues.map((sportLeague) => {
      const sportRow = requireSportOf(sportsById, sportLeague);
      return {
        ...sportLeague,
        sport: sportRow.sport,
        sportUrlSegment: sportRow.urlSegment,
        sportDisplayOrder: sportRow.displayOrder,
        participantCount: participantCounts.get(sportLeague.id) ?? 0,
        sportEventCount: eventCounts.get(sportLeague.id) ?? 0,
        contestTypes: offered.get(sportLeague.id) ?? [],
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

