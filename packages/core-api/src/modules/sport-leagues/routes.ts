/**
 * The SportLeague operation set and its roster: the participants that belong to it and their
 * ranks (#236, #1853), and its Seasons (#2003). A sport league's events are reached through the
 * event list, filtered by sport league and Season. Before #236 the same operations were reachable
 * only as `adminGetGolfLeagueRoster` and siblings, golf-named doors onto cross-sport
 * services. Reads need a signed-in user, except the list, which is platform reference data;
 * writes need the root-admin claim (A10).
 */
import { systemClock } from '../../core/clock';
import type { FastifyInstance } from 'fastify';
import type { SportLeagueListResponse } from '@poolmaster/shared/dto/sport-catalog.dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
// Registers ErrorEnvelope, which this module's error responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
import '@poolmaster/shared/dto/sport-catalog.dto';
import '@poolmaster/shared/dto/participants.dto';
import { errorResponses, schemaComponentsPlugin } from '../../plugins/schema-components';
import type { CdnInvalidator } from '../../core/cdn-invalidator';
import { PublicReadPath } from '../../core/public-cache';
import type { ReadCache } from '../../core/read-cache';
import type { SportLeagueOverviewService } from '../sport-catalog/sport-league-overview';
import { buildSportLeagueHandlers } from './handler';
import type { SportLeagueService } from '../sport-catalog/sport-league-service';
import type { SportLeaguePageService } from '../sport-catalog/sport-league-page';
import type { SportLeagueSetupChecksService } from '../sport-catalog/sport-league-setup-checks';
import type { SeasonAdminService } from '../sport-catalog/season-admin-service';
import type { SeasonScheduleStateService } from '../sport-catalog/season-schedule-state-service';
import type { AdminSlotStatusService } from '../events/admin-slot-status-service';
import type { ProviderIdentityMappingService } from '../ingestion/provider-identity-mapping-service';
import { AccessRole, PublicReason, type RouteAccess } from '../../plugins/route-access';
import { YEAR_CLOSED_REFUSAL } from '../championship/year-open';

const TAGS = ['Sport leagues'];

const errors = errorResponses;

const SPORT_LEAGUE_PARAMS = {
  type: 'object',
  required: ['sportLeagueId'],
  properties: { sportLeagueId: { type: 'string', format: 'uuid' } },
};

const SPORT_LEAGUE_SEASON_PARAMS = {
  type: 'object',
  required: ['sportLeagueId', 'sportLeagueSeasonId'],
  properties: { sportLeagueId: { type: 'string', format: 'uuid' }, sportLeagueSeasonId: { type: 'string', format: 'uuid' } },
};
/** One Season slot of a league's Season (#2644). */
const SEASON_SLOT_PARAMS = {
  type: 'object',
  required: ['sportLeagueId', 'sportLeagueSeasonId', 'seasonSlotId'],
  properties: { sportLeagueId: { type: 'string', format: 'uuid' }, sportLeagueSeasonId: { type: 'string', format: 'uuid' }, seasonSlotId: { type: 'string', format: 'uuid' } },
};

export interface SportLeaguesModuleOptions {
  cdn: CdnInvalidator;
  /** The public list this container read lately, by its filters (#1181), built by the composition root (#3244). */
  sportLeagueListCache: ReadCache<SportLeagueListResponse>;
  /**
   * The contest types pages' grouping (#3977), which lists only switched-on sport leagues, by
   * their names and URL segments: a sport league save that lands clears it.
   */
  contestTypesCatalogCache: Pick<ReadCache<unknown>, 'clear'>;
  /** The app's one sport league, overview, page and Season admin services (#3004). */
  sportLeagueService: SportLeagueService;
  sportLeagueOverviewService: SportLeagueOverviewService;
  sportLeaguePageService: SportLeaguePageService;
  /** The one setup checks read (#3303). */
  sportLeagueSetupChecksService: SportLeagueSetupChecksService;
  seasonAdminService: SeasonAdminService;
  /** The one owner of whether a Season's schedule is complete (#2644). */
  seasonScheduleStateService: SeasonScheduleStateService;
  /** The one root admin's slot status move (#2013), here for a Season slot no event plays (#2644). */
  adminSlotStatusService: Pick<AdminSlotStatusService, 'unplayedSlotMoves' | 'setUnplayedSlotStatus'>;
  providerIdentityMappingService: ProviderIdentityMappingService;
}

export function sportLeaguesModule(fastify: FastifyInstance, opts: SportLeaguesModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);
  const lists = opts.sportLeagueListCache;
  const handler = buildSportLeagueHandlers(opts.sportLeagueService, lists, opts.sportLeagueOverviewService, opts.sportLeaguePageService, opts.seasonAdminService, opts.providerIdentityMappingService, opts.sportLeagueSetupChecksService, opts.seasonScheduleStateService, opts.adminSlotStatusService, systemClock);
  const write: { readonly access: RouteAccess } = { access: { roles: [AccessRole.ROOT_ADMIN] } };

  // A write that lands changes the public list, the event pages that name the sport league (#1181),
  // and the contest types pages, which list only switched-on leagues by name (#3977): their own copy
  // here first, so CloudFront cannot refill from a stale one.
  fastify.addHook('onSend', async (request, reply, payload) => {
    if (request.method === 'GET' || request.method === 'HEAD') return payload;
    if (reply.statusCode < 400) {
      lists.clear();
      opts.contestTypesCatalogCache.clear();
      opts.cdn.invalidate([PublicReadPath.SPORT_LEAGUES, PublicReadPath.EVENT_PAGES, PublicReadPath.CONTEST_CONFIG_TEMPLATES]);
    }
    return payload;
  });

  fastify.get('/', {
    // Platform reference data, identical for every viewer; one sport league's settings are the root admin's.
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA },
    schema: {
      tags: TAGS,
      summary: 'List sport leagues',
      description: 'Every sport league, or one sport\'s, each with its participant and event counts. The one list that takes a sport: a sport league is where the sport is chosen. Anyone may read it, signed in or not: it is platform reference data, read by the root admin screens that pick a sport league. Don\'t use for: the contest types pages\' sports and leagues (getHowToPlayCatalog, getContestTypesCatalog), one sport league\'s settings (getSportLeagueSettings), or the root admin\'s Sports page (listSportLeagueOverviews).',
      operationId: 'listSportLeagues',
      querystring: schemaRef('SportLeagueListQuery'),
      response: { 200: schemaRef('SportLeagueListResponse'), ...errors(404) },
    },
    handler: handler.listSportLeagues,
  });

  fastify.get('/overview', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: TAGS,
      summary: 'List every sport league with its health, issues and season',
      description: 'The root admin\'s Sports page (#1847): every sport league, on or off, never paged, by sport (most popular first) then name. '
        + 'Each row carries its provider, sync health from the latest run of each of its syncs, '
        + 'its issues (failed syncs, draft events held by the automatic release), its season, its next event and its event count. '
        + 'No contest counts. Read from a fixed number of grouped queries, however many leagues. Root admin only. Don\'t use for: the public list of sport leagues (listSportLeagues), or one sport league\'s settings (getSportLeagueSettings).',
      operationId: 'listSportLeagueOverviews',
      response: { 200: schemaRef('SportLeagueOverviewListResponse'), ...errors(401, 403) },
    },
    handler: handler.listSportLeagueOverviews,
  });

  fastify.get('/:sportLeagueId/settings', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: TAGS,
      summary: 'Get a sport league\'s settings',
      description: 'One sport league\'s settings, on or off, as a root admin reads and edits them in its settings dialog: whether it is on, its automatic release window and its tier, pricing, scoring and rating profiles; its lock and player tier profiles are on listSportLeagues. No counts, no sport and no contest types. 404 SPORT_LEAGUE_NOT_FOUND. Root admin only. Don\'t use for: several sport leagues (listSportLeagues), the provider its syncs read (listSportLeagueSyncs), or one fact a page\'s own read can carry, as listUpcomingStarts carries each slot\'s league time zone.',
      operationId: 'getSportLeagueSettings',
      params: SPORT_LEAGUE_PARAMS,
      response: { 200: schemaRef('SportLeagueSettingsResponse'), ...errors(401, 403, 404) },
    },
    handler: handler.getSportLeagueSettings,
  });

  fastify.post('/:sportLeagueId/test-slots', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Add a test slot to the current Season',
      description: 'A labelled test slot of one of the league\'s slot definitions, in its current Season (QA only, #2004): the sync never reads or writes it, and a test event is loaded onto it as documents of the league\'s push provider, which name the slot by its id (#3290). '
        + 'It copies the definition\'s series format and pairing, and its dates are the test event\'s. '
        + '404 SPORT_LEAGUE_NOT_FOUND, SLOT_DEFINITION_NOT_FOUND; 409 SPORT_LEAGUE_HAS_NO_SEASON, SLOT_COMPETITION_NOT_IN_SEASON when the current Season lacks the competition of the definition, TEST_SLOT_LABEL_TAKEN; 422 TEST_SLOT_ENDS_BEFORE_START. Root admin only.' + ' ' + YEAR_CLOSED_REFUSAL,
      operationId: 'createTestSlot',
      params: SPORT_LEAGUE_PARAMS,
      body: schemaRef('CreateTestSlotRequest'),
      response: { 201: schemaRef('SportLeagueSeasonSlotResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.createTestSlot,
  });

  fastify.delete('/:sportLeagueId/test-slots/:seasonSlotId', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Remove a test slot',
      description: 'Removes a test slot (QA only, #2075), all or nothing: the test event on it and the slot; no participant of the league, whatever loaded it (#3871). How a browser journey cleans up after itself. '
        + '404 SEASON_SLOT_NOT_FOUND for a slot that is not the league\'s; 422 SEASON_SLOT_NOT_TEST for a slot the sync keeps; 409 EVENT_HAS_CONTESTS while a contest covers its event. Root admin only.' + ' ' + YEAR_CLOSED_REFUSAL,
      operationId: 'deleteTestSlot',
      params: {
        type: 'object',
        required: ['sportLeagueId', 'seasonSlotId'],
        properties: { sportLeagueId: { type: 'string', format: 'uuid' }, seasonSlotId: { type: 'string', format: 'uuid' } },
      },
      response: { 204: { type: 'null' }, ...errors(401, 403, 404, 409, 422) },
    },
    handler: handler.deleteTestSlot,
  });

  fastify.patch('/:sportLeagueId', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Update a sport league',
      description: 'The current Season is never set here: the daily recompute sets it (#2003). '
        + 'Which provider each sync reads is `selectSyncProviders`\' (#3288). '
        + '409 SPORT_LEAGUE_NOT_SYNCED when the save turns the league on with no events provider: every active league is provider-synced (#2624). '
        + 'autoReleaseDaysBeforeStart sets how many days before its next slot to start a synced draft event is released on its own once its ready checks pass (#2049), within the league\'s autoReleaseDaysRange, or null for never (#1823). '
        + '422 PROFILE_FIRST_SOURCES_DIFFER when the league\'s tier and pricing profiles, as the update leaves them, start with different sources (#2160), its `details` a `ProfileFirstSourcesRefusalDetails` naming the field `pricingProfile`. '
        + '409 PLATFORM_TIER_PROFILE_TIER_TOO_SMALL when platformTierProfileId would leave a tier of a team playoff the league has a tiered contest setup for with too few teams, every place in its field filled (#4367), its `details` a `PlayoffTierTooSmallDetails` naming the field `platformTierProfileId` and the tier. '
        + '422 PLAYER_TIER_PROFILE_NOT_BY_RATING when playerPlatformTierProfileId names a profile whose first source is not RATING (#2030). '
        + '409 SPORT_LEAGUE_CLUTCH_CARD_RUNNING when clearing the scoring, rating or player tier profile would leave the league no longer offering the Clutch Card while one of its Clutch Cards is not yet finished (#3520), its `details` a `ClutchCardsRunningDetails` naming them (#3557). '
        + '404 PLATFORM_LOCK_PROFILE_NOT_FOUND when platformLockProfileId names no lock profile. Another lock profile works out again, by job, the locks still ahead of the league\'s unfinished events, by the one lock rule; lockProfileChange answers how many events and hand-set locks that moves (#3080). Root admin only.',
      operationId: 'updateSportLeague',
      params: SPORT_LEAGUE_PARAMS,
      body: schemaRef('UpdateSportLeagueRequest'),
      response: { 200: schemaRef('UpdateSportLeagueResponse'), ...errors(403, 404, 409, 422) },
    },
    handler: handler.updateSportLeague,
  });

  fastify.put('/:sportLeagueId/sync-providers', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Choose the provider some of a sport league\'s syncs read',
      description: 'The one writer of which provider league each of a sport league\'s syncs reads (#3288): the syncs named, or every sync the provider league offers the league, read it from now on, mapping the league to it when it is not yet; a null provider league turns them off (turning the events sync off turns every sync off). '
        + 'Refused as `previewSyncProviderChange` answers for the same change, by the same function: 404 PROVIDER_LEAGUE_NOT_FOUND, 422 PROVIDER_SPORT_MISMATCH, 409 PROVIDER_NOT_RUNNING, 422 SYNC_KIND_NOT_OFFERED, 409 SYNC_PROVIDER_EVENTS_REQUIRED, 409 SPORT_LEAGUE_NOT_SYNCED, and 409 PROVIDER_SWITCH_NOT_READY unless the preview is READY, its `details` a `ProviderSwitchNotReadyDetails` with the preview\'s state, blockers and stranded Clutch Cards (#3557) (a sync moving to another provider league waits for the newest re-map onto it to finish and for the league\'s open ERROR findings, #2032; a change of the box scores sync to a provider sending no player stats, or turning it off, waits while a Clutch Card is not yet finished, #3536). '
        + 'A provider with a provider league no sync of the league reads any more has its warnings and notices for the league closed (a provider league still read raises its own again on its next sync). Answers which of the league\'s syncs read a provider now. Root admin only.',
      operationId: 'selectSyncProviders',
      params: SPORT_LEAGUE_PARAMS,
      body: schemaRef('SyncProvidersRequest'),
      response: { 200: schemaRef('SyncProvidersResponse'), ...errors(403, 404, 409, 422) },
    },
    handler: handler.selectSyncProviders,
  });

  fastify.get('/:sportLeagueId/sync-providers/change', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: TAGS,
      summary: 'Preview a change of the provider a sport league\'s syncs read',
      description: 'What `selectSyncProviders` would do with the same change (#3288), from the same function: the syncs it writes and those that switch provider league, which syncs read a provider after it, and its state: READY, CHECKING while the re-map onto the new provider league is queued or running, or BLOCKED with each blocker (a re-map not finished, open ERROR findings, a ranked pick\'em the new poll cannot cover, a Clutch Card not yet finished that would lose its player stats). '
        + 'Lists the standing admin overrides of facts a switching sync writes, each with what the new provider\'s first sync does to it by its kind (a fill gives way to the first full value; a correction is kept and a differing value held out). Refused as the change is: 404 PROVIDER_LEAGUE_NOT_FOUND, 422 PROVIDER_SPORT_MISMATCH, 409 PROVIDER_NOT_RUNNING, 422 SYNC_KIND_NOT_OFFERED, 409 SYNC_PROVIDER_EVENTS_REQUIRED, 409 SPORT_LEAGUE_NOT_SYNCED. Root admin only.',
      operationId: 'previewSyncProviderChange',
      params: SPORT_LEAGUE_PARAMS,
      querystring: schemaRef('SyncProviderChangeQuery'),
      response: { 200: schemaRef('SyncProviderChangeDto'), ...errors(403, 404, 409, 422) },
    },
    handler: handler.previewSyncProviderChange,
  });

  fastify.delete('/:sportLeagueId', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Delete a sport league',
      description: 'Deletes a sport league nothing uses any more and takes it out of every league\'s favorite sport leagues. '
        + '409 SPORT_LEAGUE_IN_USE while it has an event in any year, a contest setup, an event page offer, a league\'s cup or a participant: '
        + 'delete its events first; the others are reference data or league history, and the sport league stays. Root admin only.',
      operationId: 'deleteSportLeague',
      params: SPORT_LEAGUE_PARAMS,
      response: { 204: { type: 'null' }, ...errors(403, 404, 409) },
    },
    handler: handler.deleteSportLeague,
  });

  fastify.get('/:sportLeagueId/syncs', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: TAGS,
      summary: 'List a sport league\'s syncs with their health, latest run and what drives them',
      description: 'The League page\'s Syncs card (#1865): one row per sync kind (event list, fields, live scores and results), always all three. '
        + 'Health follows the Sports page\'s rule from that sync\'s latest run; '
        + 'live scores follow the webhook while the provider\'s webhooks are on, and every other sync runs on the one ingestion schedule. Root admin only.',
      operationId: 'listSportLeagueSyncs',
      params: SPORT_LEAGUE_PARAMS,
      response: { 200: schemaRef('SportLeagueSyncListResponse'), ...errors(401, 403, 404) },
    },
    handler: handler.listSyncs,
  });

  fastify.get('/:sportLeagueId/setup-checks', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: TAGS,
      summary: 'List a sport league\'s setup checks, each with its state, its one action and the finding it is',
      description: 'What must hold for the sport league to run (#3303), always all six checks in check order: switched on, a provider for its syncs, its Season known to the provider, slots matched, Season slots dated, and its next Season added. '
        + 'Before the league is switched on each check is judged by the one function its finding\'s raiser also asks; once it is on, each check fails while a finding of its home is open, and names the first seen of them. '
        + 'A failing check carries the one action a root admin takes, with its target. The League page\'s Setup checks card shows it, and Findings lists the same findings. '
        + 'Read from a fixed number of queries, however many Seasons, slots and findings. Root admin only.',
      operationId: 'listSportLeagueSetupChecks',
      params: SPORT_LEAGUE_PARAMS,
      response: { 200: schemaRef('SportLeagueSetupCheckListResponse'), ...errors(401, 403, 404) },
    },
    handler: handler.listSetupChecks,
  });

  fastify.get('/:sportLeagueId/provider-leagues', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: TAGS,
      summary: 'List the provider leagues a sport league may sync from',
      description: 'The sport league settings\' provider choices (#2064): every provider league that plays the league\'s sport and that, with its provider, is switched on and running, '
        + 'each with its provider\'s name, by provider then league name. The same rule as the sync provider write\'s 422 PROVIDER_SPORT_MISMATCH and 409 PROVIDER_NOT_RUNNING, so the list never offers one the write refuses. '
        + '404 SPORT_LEAGUE_NOT_FOUND for an unknown sport league. Root admin only.',
      operationId: 'listSyncableProviderLeagues',
      params: SPORT_LEAGUE_PARAMS,
      response: { 200: schemaRef('SyncableProviderLeagueListResponse'), ...errors(401, 403, 404, 409, 422) },
    },
    handler: handler.listSyncableProviderLeagues,
  });

  fastify.get('/:sportLeagueId/positions', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: TAGS,
      summary: 'List a sport league\'s positions with their provider codes',
      description: 'The League page\'s Structure tab (#2001): every playing position of the sport league, by display order, never paged, '
        + 'with whether its players can be picked into a field and each provider\'s codes for it. Set by migration; read-only. '
        + 'Read in a fixed number of queries. Root admin only.',
      operationId: 'listSportLeaguePositions',
      params: SPORT_LEAGUE_PARAMS,
      response: { 200: schemaRef('SportLeaguePositionListResponse'), ...errors(401, 403, 404) },
    },
    handler: handler.listPositions,
  });

  fastify.get('/:sportLeagueId/conferences', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: TAGS,
      summary: 'List a sport league\'s conferences and divisions with their provider codes',
      description: 'The League page\'s Structure tab (#2052): every conference of the sport league, by display order, never paged, '
        + 'each with its divisions and each provider\'s codes for both. Set by migration; read-only. Which conference a team is in is '
        + 'kept per Season by the events sync. Read in a fixed number of queries. Root admin only.',
      operationId: 'listSportLeagueConferences',
      params: SPORT_LEAGUE_PARAMS,
      response: { 200: schemaRef('SportLeagueConferenceListResponse'), ...errors(401, 403, 404) },
    },
    handler: handler.listConferences,
  });

  fastify.get('/:sportLeagueId/structure', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: TAGS,
      summary: 'Get a sport league\'s phases, competitions and slot definitions with their provider mappings',
      description: 'The League page\'s Structure tab (#2002): the sport league\'s timeless phases, in the order a Season plays them, '
        + 'each with its competitions in order (#2153) and each competition\'s slot definitions in play order with their provider mappings. Set by migration, so there is no write. '
        + 'Read from a fixed number of queries, however many slots. Root admin only.',
      operationId: 'getSportLeagueStructure',
      params: SPORT_LEAGUE_PARAMS,
      response: { 200: schemaRef('SportLeagueStructureResponse'), ...errors(401, 403, 404) },
    },
    handler: handler.getStructure,
  });

  fastify.get('/:sportLeagueId/seasons', {
    access: { roles: [AccessRole.SIGNED_IN] },
    schema: {
      tags: TAGS,
      summary: 'List a sport league\'s Seasons with their provider ids, phases, competitions and slots',
      description: 'Every Season of the sport league (#2003), latest first, each with whether it is current, each provider\'s id for it, '
        + 'and its phases with their status, each phase\'s competitions with their status and champion (#2153), and each competition\'s slots in play order, test slots included. A root admin adds the next Season (createSportLeagueSeason). '
        + 'What the league page\'s Season tab lists and every Season picker offers, labelled by name. Read from a fixed number of queries, however many Seasons and slots. '
        + 'Any signed-in user may read it.',
      operationId: 'listSportLeagueSeasons',
      params: SPORT_LEAGUE_PARAMS,
      response: { 200: schemaRef('SportLeagueSeasonListResponse'), ...errors(401, 404) },
    },
    handler: handler.listSeasons,
  });

  fastify.get('/:sportLeagueId/seasons/next-proposal', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: TAGS,
      summary: 'Get the values the next Season\'s form starts from',
      description: 'What the Create next Season form starts from (#1995): the latest Season\'s championship year and dates moved on by the gap between the last two Seasons, '
        + 'and the latest Season\'s name and provider season id for reference only: the admin types the new name and id. '
        + 'With fewer than two Seasons nothing is proposed, and every value is null. 404 SPORT_LEAGUE_NOT_FOUND. Root admin only.',
      operationId: 'getNextSportLeagueSeasonProposal',
      params: SPORT_LEAGUE_PARAMS,
      response: { 200: schemaRef('NextSportLeagueSeasonProposalResponse'), ...errors(401, 403, 404) },
    },
    handler: handler.getNextSeasonProposal,
  });

  fastify.post('/:sportLeagueId/seasons', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Add a sport league\'s next Season',
      description: 'Adds the Season after the league\'s latest (#1995), from the facts the admin enters: its name, championship year, dates and its id at the league\'s selected provider. '
        + 'Everything else is copied from the league\'s definitions in one write: its phases, competitions, a slot for every slot definition the selected provider does not place by name, '
        + 'its bracket seats and play-in links. The same write queues the events sync for the new Season, and makes it current when it is already under way. '
        + '404 SPORT_LEAGUE_NOT_FOUND; 409 SPORT_LEAGUE_NOT_SYNCED for a league with no feed, SEASON_DATES_INVALID when it does not end after it starts, '
        + 'SEASON_NOT_AFTER_LATEST when its championship year or start is not after the latest Season\'s, SEASON_OVERLAPS when it starts before the latest Season ends; 409 PROVIDER_SEASON_ID_TAKEN when another Season has that provider id, '
        + 'SEASON_EXISTS when a Season added meanwhile took its championship year or provider id. Root admin only.',
      operationId: 'createSportLeagueSeason',
      params: SPORT_LEAGUE_PARAMS,
      body: schemaRef('CreateSportLeagueSeasonRequest'),
      response: { 201: schemaRef('CreatedSportLeagueSeasonResponse'), ...errors(400, 401, 403, 404, 409, 422) },
    },
    handler: handler.createSeason,
  });

  fastify.post('/:sportLeagueId/provider-identity-mappings', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Write a league\'s identity mapping rows',
      description: 'For a league some sync of which reads a provider naming our own keys (ProviderSettingsDto.namesOurKeys, #3282; its events sync or another, #3288): writes, at each such provider league its syncs read, the provider mapping row of each of the league\'s slot definitions, positions, conferences, divisions and seed groups '
        + 'that has none there, and the id there of each of its events, of each participant that holds none there yet and of each Game. Each row\'s provider value is the definition\'s own key or code, or the event\'s, participant\'s or Game\'s own id, which is how that provider\'s documents name it; an event, participant or Game made later gets its id there as it is made. '
        + 'Run it once the league syncs from such a provider, and again whenever a definition is added: only missing rows are written, so a second call answers zeros. '
        + 'The same write resolves the open SLOT_VALUE_UNMAPPED, CONFERENCE_UNMAPPED and DIVISION_UNMAPPED findings about the values now mapped, and an open SEED_GROUP_UNMAPPED finding only where the competition it names gained a seed group row for its value (a competition with no group of that code keeps its finding); those findings offer this call as WRITE_IDENTITY_MAPPINGS. '
        + '404 SPORT_LEAGUE_NOT_FOUND; 409 SPORT_LEAGUE_NOT_SYNCED for a league that syncs from no provider, PROVIDER_NAMES_ITS_OWN_VALUES for a league none of whose syncs reads a provider naming our keys. A refusal writes nothing. Root admin only.',
      operationId: 'writeSportLeagueProviderIdentityMappings',
      params: SPORT_LEAGUE_PARAMS,
      response: { 200: schemaRef('ProviderIdentityMappingsResponse'), ...errors(401, 403, 404, 409, 422) },
    },
    handler: handler.writeProviderIdentityMappings,
  });

  fastify.post('/:sportLeagueId/seasons/:sportLeagueSeasonId/provider-ids', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Enter a Season\'s id at another provider league of the sport league',
      description: 'Writes a Season\'s id at one of the league\'s provider leagues that has none for it (#2596), as the admin enters it from that provider\'s feed: '
        + 'a Season added with createSportLeagueSeason has an id at the selected provider league only, and re-mapping onto another provider league raises a '
        + 'REMAP_MAPPING_MISSING ERROR for it, which holds the switch, until its id there is entered. Written once. '
        + '404 SPORT_LEAGUE_NOT_FOUND, SPORT_LEAGUE_SEASON_NOT_FOUND for a Season not of the league, PROVIDER_LEAGUE_NOT_FOUND for a provider league the league is not mapped to; '
        + '409 PROVIDER_SEASON_ID_SET when the Season has an id there already, PROVIDER_SEASON_ID_TAKEN when another Season of the league has that id there. Root admin only.',
      operationId: 'addSportLeagueSeasonProviderId',
      params: SPORT_LEAGUE_SEASON_PARAMS,
      body: schemaRef('AddSportLeagueSeasonProviderIdRequest'),
      response: { 201: schemaRef('AddedSportLeagueSeasonProviderIdResponse'), ...errors(400, 401, 403, 404, 409) },
    },
    handler: handler.addSeasonProviderId,
  });

  // The screen is the front-end phase's (#3504): until then a root admin calls these.
  const scheduleNoScreen = { decision: '#2644', why: 'A root admin states a Season\'s schedule complete by calling the API until the Sports page shows it.', until: '#3504' } as const;

  fastify.get('/:sportLeagueId/seasons/:sportLeagueSeasonId/schedule-state', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    noScreen: scheduleNoScreen,
    schema: {
      tags: TAGS,
      summary: 'Read whether a Season\'s schedule is complete',
      description: 'Whether the Season\'s schedule is complete (#2644): every slot it will play has its Season slot. An all-slots cup (a Season Cup, a Clutch Cup) crowns only once it is COMPLETE, '
        + 'since a Season\'s slots can be made as its feed names them. A feed that states it writes it; for every other league a root admin states it (setSportLeagueSeasonScheduleState), a fill the feed\'s own value replaces. '
        + 'Answers the value (null while no source has said), the standing override holding a root admin\'s entry, and what stating it complete would do: the open all-slots cups of the Season in every league, and its real slots not finished yet. '
        + '404 SPORT_LEAGUE_NOT_FOUND, SPORT_LEAGUE_SEASON_NOT_FOUND for a Season not of the league. Root admin only.',
      operationId: 'getSportLeagueSeasonScheduleState',
      params: SPORT_LEAGUE_SEASON_PARAMS,
      response: { 200: schemaRef('SeasonScheduleStateResponse'), ...errors(401, 403, 404) },
    },
    handler: handler.getSeasonScheduleState,
  });

  fastify.put('/:sportLeagueId/seasons/:sportLeagueSeasonId/schedule-state', {
    ...write,
    noScreen: scheduleNoScreen,
    schema: {
      tags: TAGS,
      summary: 'State a Season\'s schedule complete',
      description: 'A root admin states the Season\'s schedule complete (#2644), once the league has published its whole schedule, with a note saying where: a fill, recorded as an admin override on the Season with the value in one unit of work. '
        + 'Its open all-slots cups then crown once every slot has finished and every contest they count is final, at once where that is so already. Answers what it did in `entry`, the Season member of every entry\'s one answer (AdminEntryConsequenceDto): the counts getSportLeagueSeasonScheduleState offered. '
        + 'Undo is removeAdminOverride, which clears it. A feed that states the schedule replaces the entry with its own value. '
        + '404 SPORT_LEAGUE_NOT_FOUND, SPORT_LEAGUE_SEASON_NOT_FOUND; 409 ADMIN_OVERRIDE_SAME_AS_FEED when it is COMPLETE already, SEASON_SCHEDULE_STATE_FED when the feed states INCOMPLETE (its document is then the way to change it). Root admin only.' + ' ' + YEAR_CLOSED_REFUSAL,
      operationId: 'setSportLeagueSeasonScheduleState',
      params: SPORT_LEAGUE_SEASON_PARAMS,
      body: schemaRef('SetSeasonScheduleStateRequest'),
      response: { 200: schemaRef('SetSeasonScheduleStateResponse'), ...errors(400, 401, 403, 404, 409) },
    },
    handler: handler.setSeasonScheduleState,
  });

  const unplayedSlotNoScreen = { decision: '#2644', why: 'A root admin finishes a Season slot no event plays by calling the API until the Sports page shows it.', until: '#3504' } as const;

  fastify.get('/:sportLeagueId/seasons/:sportLeagueSeasonId/slots/:seasonSlotId/status-moves', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    noScreen: unplayedSlotNoScreen,
    schema: {
      tags: TAGS,
      summary: 'List the status moves of a Season slot no event plays',
      description: 'The statuses a root admin may set a real Season slot no event plays to now (setSeasonSlotStatus), each with its consequence, for the confirm (#2644): '
        + 'a slot the import made no event for (its provider event had started when the league was synced, or no contest template lists it) stays SCHEDULED for good, and holds every cup covering it. '
        + 'COMPLETED or CANCELLED only, since nothing starts a slot no event plays; none once it is COMPLETED or CANCELLED. Each says the contests its finish settles and the leagues they are in, and whether an event may still be made for the slot (eventMayStillBeMade). '
        + 'A finished slot takes no event (#3505): while eventMayStillBeMade is true (its Season\'s schedule is not stated complete), the feed may still list an event for it, and such an event is then not played: the events sync skips it as SLOT_FINISHED and raises EVENT_LISTED_FOR_FINISHED_SLOT on the slot. '
        + 'The same function as listEventSlotStatusMoves, told no event plays it. Changes nothing. '
        + '404 SEASON_SLOT_NOT_FOUND for a slot not of the league\'s Season; 409 SEASON_SLOT_HAS_EVENT for a slot an event plays (listEventSlotStatusMoves is its way in). Root admin only.',
      operationId: 'listSeasonSlotStatusMoves',
      params: SEASON_SLOT_PARAMS,
      response: { 200: schemaRef('SlotStatusMovesResponse'), ...errors(400, 401, 403, 404, 409) },
    },
    handler: handler.listSeasonSlotStatusMoves,
  });

  fastify.post('/:sportLeagueId/seasons/:sportLeagueSeasonId/slots/:seasonSlotId/status', {
    ...write,
    noScreen: unplayedSlotNoScreen,
    schema: {
      tags: TAGS,
      summary: 'Complete or cancel a Season slot no event plays',
      description: 'A root admin completes or cancels a real Season slot no event plays (#2644), as the league played it or not: to one of listSeasonSlotStatusMoves. '
        + 'The slot keeps who set it and when; its Season competition follows in the same request, its contests settle and the cups it finishes crown, as when an event\'s slot finishes; its SLOT_NOT_PLAYED finding resolves. '
        + 'The answer is what the move did, the consequence listSeasonSlotStatusMoves offered for it. No move takes the slot out of COMPLETED or CANCELLED, and its contests settle as it stands; the slot\'s play is final only once eventMayStillBeMade is false. '
        + 'A finished slot takes no event (#3505): while eventMayStillBeMade is true (its Season\'s schedule is not stated complete), the feed may still list an event for it, and such an event is then not played: the events sync skips it as SLOT_FINISHED and raises EVENT_LISTED_FOR_FINISHED_SLOT on the slot. Setting the status it already has changes nothing. '
        + '404 SEASON_SLOT_NOT_FOUND for a slot not of the league\'s Season; 409 SEASON_SLOT_HAS_EVENT for a slot an event plays (setEventSlotStatus is its way in), '
        + 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED for a status not offered, or when the slot moved elsewhere while this ran. Root admin only.' + ' ' + YEAR_CLOSED_REFUSAL,
      operationId: 'setSeasonSlotStatus',
      params: SEASON_SLOT_PARAMS,
      body: schemaRef('SetSeasonSlotStatusRequest'),
      response: { 200: schemaRef('SetSlotStatusResponse'), ...errors(400, 401, 403, 404, 409) },
    },
    handler: handler.setSeasonSlotStatus,
  });

  fastify.get('/:sportLeagueId/events/overview', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: TAGS,
      summary: 'List every event of a sport league with its release, field, issues and last sync',
      description: 'The League page\'s Events grid (#1865): every event of the sport league, every year, never paged, by start. '
        + 'Each carries its release mode and date, its latest automatic release check, its field size, its own issues (SYNC, RELEASE) and when a sync last ran on it. '
        + 'Read from a fixed number of grouped queries, however many events. Root admin only. '
        + 'Don\'t use for: the events a contest can be set up on (listContestEvents, one office league\'s Create contest list); one event\'s readiness counts and release checks (getEvent), or its header and syncs (getEventOverview).',
      operationId: 'listSportLeagueEventOverviews',
      params: SPORT_LEAGUE_PARAMS,
      response: { 200: schemaRef('SportLeagueEventOverviewListResponse'), ...errors(401, 403, 404) },
    },
    handler: handler.listEventOverviews,
  });

  fastify.get('/:sportLeagueId/participants/overview', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: TAGS,
      summary: 'List every participant of a sport league with its feed id and who added it',
      description: 'The League page\'s Participants grid (#1865): every participant of the sport league, never paged, by name, '
        + 'with its provider\'s feed id, when a sync last saw it in the feed, and whether the feed or a root admin added it. Read in a fixed number of queries. Root admin only. Don\'t use for: who competes, best rank first (listSportLeagueParticipants), or one participant (getParticipant).',
      operationId: 'listSportLeagueParticipantOverviews',
      params: SPORT_LEAGUE_PARAMS,
      response: { 200: schemaRef('SportLeagueParticipantOverviewListResponse'), ...errors(401, 403, 404) },
    },
    handler: handler.listParticipantOverviews,
  });

  fastify.get('/:sportLeagueId/participants', {
    access: { roles: [AccessRole.SIGNED_IN] },
    schema: {
      tags: TAGS,
      summary: 'List a sport league\'s participants',
      description: 'Who competes in the sport league (#1853), best rank first, unranked last, then by name. Never paged. Don\'t use for: the League page\'s Participants grid with feed ids (listSportLeagueParticipantOverviews), or one participant (getParticipant).',
      operationId: 'listSportLeagueParticipants',
      params: SPORT_LEAGUE_PARAMS,
      response: { 200: schemaRef('SportLeagueParticipantListResponse'), ...errors(404) },
    },
    handler: handler.listParticipants,
  });

  fastify.patch('/:sportLeagueId/participants/rankings', {
    ...write,
    schema: {
      tags: TAGS,
      summary: 'Re-rank a sport league\'s participants',
      description: 'Root admin only. All or none; every participant named must be the sport league\'s.',
      operationId: 'updateSportLeagueParticipantRankings',
      params: SPORT_LEAGUE_PARAMS,
      body: schemaRef('SportLeagueParticipantRankingsRequest'),
      response: { 200: schemaRef('SportLeagueParticipantListResponse'), ...errors(403, 404) },
    },
    handler: handler.updateParticipantRankings,
  });
}
