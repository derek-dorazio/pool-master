/**
 * Ingestion module — the operations over sports-data ingestion: providers, sync submissions
 * and their history, and the provider catalog browse. Mounted at /api/v1/ingestion. A
 * competitor the feed could not match is a sync finding (#1999), on its own routes under
 * /api/v1/ingestion/sync-findings.
 *
 * Every operation is root-admin (#205): `admin` is the permission, `ingestion` is what these
 * operations administer.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
// Registers ErrorEnvelope, which this module's error responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto/ingestion.dto';
import '@poolmaster/shared/dto/provider-document.dto';
import '@poolmaster/shared/dto/activity.dto';
import type { LeagueEventsSyncRequest, ProviderRemapRequest } from '@poolmaster/shared/dto';
import { errorResponses, schemaComponentsPlugin } from '../../plugins/schema-components';
import type { ProviderRegistry } from './core/provider-registry';
import type { IngestionService } from './ingestion-service';
import type { ProviderSettingsService } from './provider-settings-service';
import type { ProviderDocumentService } from './provider-document-service';
import type { NewestProviderDocumentReader } from './newest-provider-document';
import type { SampleProviderDocumentReader } from './sample-provider-document';
import { createIngestionHandlers } from './handler';
import { toActivityJobDto } from '../../mappers';
import type { LeagueEventsSync } from '../events/league-events-sync';
import type { ActivityService } from '../activity/activity-service';
import type { ProviderRemapService } from './remap/provider-remap-service';
import type { JobStarter } from '../background-jobs/background-job-queue';
import { AccessRole } from '../../plugins/route-access';
import { onlyOne } from '@poolmaster/shared/domain';
import { YEAR_CLOSED_REFUSAL } from '../championship/year-open';

export interface IngestionModuleOptions {
  ingestionService: IngestionService;
  providerRegistry: ProviderRegistry;
  /** A sport league's events sync (#1819), for its Sync now. */
  leagueEventsSync: Pick<LeagueEventsSync, 'syncNowJob'>;
  /** A sport league's re-map before a provider switch (#2032), for its Run re-mapping. */
  providerRemap: Pick<ProviderRemapService, 'remapJob'>;
  /**
   * Starts the job a root admin's Sync now or Run re-mapping asks for (#3152): a route that starts
   * work on request holds the starter, and the services under it only build the job.
   */
  jobs: Pick<JobStarter, 'enqueueRequestReturning'>;
  /** Answers the queued job as its Activity row reads. */
  activity: Pick<ActivityService, 'present'>;
  /** The Providers page's edits (#1997). */
  providerSettings: ProviderSettingsService;
  /** Loading a provider document (#3282). */
  providerDocuments: Pick<ProviderDocumentService, 'load'>;
  /** The last document loaded for one of a sport league's syncs (#3282). */
  newestProviderDocuments: Pick<NewestProviderDocumentReader, 'read'>;
  /** A sample document for one of a sport league's syncs (#3283). */
  sampleProviderDocuments: Pick<SampleProviderDocumentReader, 'read'>;
}


/** The largest provider document the load route takes: 5 MB, several times a Season's schedule with every game. */
const PROVIDER_DOCUMENT_BODY_LIMIT_BYTES = 5 * 1024 * 1024;

export function ingestionModule(fastify: FastifyInstance, opts: IngestionModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const errors = (...statuses: number[]) => errorResponses(401, 403, ...statuses);

  const handler = createIngestionHandlers(
    opts.ingestionService,
    opts.providerSettings,
    opts.providerDocuments,
    opts.newestProviderDocuments,
    opts.sampleProviderDocuments,
  );

  fastify.get('/providers', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'List sports-data providers with their recent health and settings',
      description: 'Every provider with a Provider row, each with its health worked out from its own sync runs that finished in the last hour (nothing calls a provider for this request), how many of its events are scheduled or in progress, how many sport leagues it syncs, its rate-limited jobs of the last 24 hours, and its settings and leagues (#1997).',
      operationId: 'listProviders',
      response: { 200: schemaRef('ProviderListResponse'), ...errors() },
    },
    handler: handler.listProviders,
  });

  fastify.patch('/provider-settings/:providerId', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'Change a provider\'s settings',
      description: 'The Providers page\'s edit (#1997); omitted fields are left alone. Every task reads the row for each sync and call, so a change takes effect at the next one. '
        + '404 PROVIDER_NOT_FOUND when there is no such Provider row. '
        + '409 PROVIDER_WEBHOOK_SECRET_MISSING when webhooksEnabled is true while the provider\'s signing secret is not set in this environment. '
        + '422 PROVIDER_NOT_CALLED when connection is given, or webhooksEnabled is true, for a provider with no connection. '
        + '409 PROVIDER_CLUTCH_CARD_RUNNING when hasPlayerStats is false while a sport league whose box scores sync reads the provider has a Clutch Card not yet finished, which would then score, rate and tier nothing: its `details` a `ClutchCardsRunningDetails` naming each contest and its sport league (#3557), and nothing is saved. Root admin only.',
      operationId: 'updateProviderSettings',
      params: { type: 'object', required: ['providerId'], properties: { providerId: { type: 'string', format: 'uuid', description: 'The Provider row (ProviderSettingsDto.id).' } } },
      body: schemaRef('UpdateProviderRequest'),
      response: { 200: schemaRef('ProviderSettingsResponse'), ...errors(400, 404, 409, 422) },
    },
    handler: handler.updateProvider,
  });

  fastify.patch('/provider-settings/:providerId/leagues/:providerLeagueId', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'Change one of a provider\'s leagues',
      description: 'The Providers page\'s league edit (#1997); omitted fields are left alone. Every task reads the league with each sync, so a change takes effect at the next one. '
        + 'loadExpectations, when given, replaces the league\'s expected gaps between loads as one set (#3282): while an event of a league syncing from it is in play and a kind\'s newest load is older than its gap, the findings check raises PROVIDER_LOAD_OVERDUE, and the next load of the kind resolves it. '
        + '404 PROVIDER_LEAGUE_NOT_FOUND when the provider has no such league. 422 PROVIDER_TAKES_NO_DOCUMENTS for expected gaps given to a league of a provider the API calls over the network. Root admin only.',
      operationId: 'updateProviderLeague',
      params: {
        type: 'object',
        required: ['providerId', 'providerLeagueId'],
        properties: {
          providerId: { type: 'string', format: 'uuid', description: 'The Provider row (ProviderSettingsDto.id).' },
          providerLeagueId: { type: 'string', format: 'uuid', description: 'The provider league (ProviderLeagueDto.id).' },
        },
      },
      body: schemaRef('UpdateProviderLeagueRequest'),
      response: { 200: schemaRef('ProviderLeagueResponse'), ...errors(400, 404, 422) },
    },
    handler: handler.updateProviderLeague,
  });

  fastify.post('/provider-settings/test-data', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'Make the test data provider',
      description: 'Makes the provider of made-up test documents where it has no row yet (#3282), and answers its id; calling it again answers the same row and changes nothing. '
        + 'The provider is never called over the network, syncs when a document is loaded, and names a league\'s slots, positions, conferences, divisions and seed groups by our own keys and codes. '
        + 'Every task serves it from its next request. Its leagues are added with createProviderLeague. '
        + '403 TEST_DATA_NOT_ALLOWED in an environment that allows no test data (staging and production), where nothing is written. Root admin only.',
      operationId: 'createTestDataProvider',
      response: { 200: schemaRef('ProviderCreatedResponse'), ...errors() },
    },
    handler: handler.createTestDataProvider,
  });

  fastify.post('/provider-settings/:providerId/leagues', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'Add a league to a provider whose reads return loaded documents',
      description: 'Adds one of the provider\'s own leagues (#3282), enabled, which a sport league can then be mapped to and synced from; the task that takes the request serves it at once, and another task reads the provider rows again the first time a request or a sync names a league it does not hold. '
        + '404 PROVIDER_NOT_FOUND. 409 PROVIDER_LEAGUE_CODE_TAKEN when the provider already has a league with the code. '
        + '422 PROVIDER_LEAGUES_NOT_ADDABLE for a provider the API calls over the network (connection is not null), whose leagues are the ones its feed reads. Root admin only.',
      operationId: 'createProviderLeague',
      params: { type: 'object', required: ['providerId'], properties: { providerId: { type: 'string', format: 'uuid', description: 'The Provider row (ProviderSettingsDto.id).' } } },
      body: schemaRef('CreateProviderLeagueRequest'),
      response: { 201: schemaRef('ProviderLeagueResponse'), ...errors(400, 404, 409, 422) },
    },
    handler: handler.createProviderLeague,
  });

  fastify.post('/provider-documents', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    // A Season's schedule with its games is the largest document; a larger body is refused as an invalid request (400).
    bodyLimit: PROVIDER_DOCUMENT_BODY_LIMIT_BYTES,
    // Not the general pattern: every other route lets its published schema answer 400. This one checks the body in its
    // handler against the document schema, because a document in another shape version must be refused by its own
    // code (422) before its content is read against the current shape.
    attachValidation: true,
    schema: {
      tags: ['Ingestion'],
      summary: 'Load a provider document',
      description: 'Loads one document for a provider whose reads return loaded documents (#3282): what that provider states for one sync kind and scope. The document is stored as the newest of its scope, '
        + 'and the sync of its kind is queued for each Season or event it is for, the same jobs "Sync now" queues; both are written together or not at all, and the answer comes at once (202). Follow the syncs on Activity. '
        + 'Loading a document again replaces what the provider states for that scope: a sync of an unchanged document changes nothing. A document states its whole scope, so an event or participant left out of it is one the provider no longer states. '
        + 'A body over 5 MB answers 400. '
        + '400 FST_ERR_VALIDATION naming each field that does not fit the kind\'s shape. 404 PROVIDER_NOT_FOUND, or PROVIDER_LEAGUE_NOT_FOUND. '
        + '422 PROVIDER_DOCUMENT_SHAPE_VERSION for a shapeVersion that is not the kind\'s current one; PROVIDER_TAKES_NO_DOCUMENTS for a provider the API calls over the network; PROVIDER_LEAGUE_DISABLED for a provider league that is switched off; '
        + 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN when nothing synced from the provider league has the Season id, event read id or game ids the document names; '
        + 'PROVIDER_DOCUMENT_NOTHING_TO_SYNC when the events it is for take no sync of the kind now, or none of a game scores document\'s games is a Game of them. A refused load stores nothing. '
        + 'Game scores are synced for each event whose own Games hold an id at the provider league for one of the document\'s games, and each event takes only those games (#3288); a game no Game holds is listed in gamesNotHeld, never placed. Root admin only.',
      operationId: 'loadProviderDocument',
      body: schemaRef('ProviderDocument'),
      response: { 202: schemaRef('ProviderDocumentLoadResponse'), ...errors(400, 404, 409, 422) },
    },
    handler: handler.loadProviderDocument,
  });

  fastify.get('/provider-documents/newest', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'Get the last loaded provider document',
      description: 'Answers the last document loaded for one of a sport league\'s syncs (#3282), from the provider league it syncs from, exactly as `loadProviderDocument` takes it: something to edit and load back. '
        + 'It is the document as it was loaded, never the product\'s current data: a correction or fill an admin made since that load is not in it. Loading it again unchanged changes nothing. '
        + 'A kind whose documents cover one event (FIELD, SCORES, BOX_SCORES) is asked with the event, and answers the document its syncs read, which for a league whose events are found by their Season\'s slots is the Season\'s; '
        + 'a kind whose documents cover a Season (EVENTS, ROSTER) answers the one loaded for the Season asked for, the league\'s current Season when none is. '
        + '404 SPORT_LEAGUE_NOT_FOUND; SPORT_EVENT_NOT_FOUND or SPORT_LEAGUE_SEASON_NOT_FOUND for an event or Season that is not the league\'s; PROVIDER_DOCUMENT_NOT_LOADED when nothing was loaded for it yet. '
        + '409 SPORT_LEAGUE_NOT_SYNCED; PROVIDER_DOCUMENT_EVENT_REQUIRED for an event\'s kind asked with no event; PROVIDER_DOCUMENT_UNREADABLE for a stored document that no longer reads as its kind\'s current shape. Root admin only.',
      operationId: 'getNewestProviderDocument',
      querystring: schemaRef('NewestProviderDocumentQuery'),
      response: { 200: schemaRef('ProviderDocument'), ...errors(404, 409, 422) },
    },
    handler: handler.getNewestProviderDocument,
  });

  fastify.get('/provider-documents/sample', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'Get a sample provider document',
      description: 'Answers a sample document for one of a sport league\'s syncs (#3283), to start from where nothing has been loaded for it yet: the kind\'s example document in its current shape version (the example `ProviderDocument` publishes for the kind), with its header filled from the scope asked for '
        + '(the provider code and provider league code the kind syncs from, and the provider\'s id for the Season, or the id the event is read by). Its body is example values only, named as examples; loading it unchanged is refused with 422 PROVIDER_DOCUMENT_IS_THE_SAMPLE. '
        + 'Asked with the same query, and the scope resolved the same way, as `getNewestProviderDocument`. '
        + '404 SPORT_LEAGUE_NOT_FOUND; SPORT_EVENT_NOT_FOUND or SPORT_LEAGUE_SEASON_NOT_FOUND for an event or Season that is not the league\'s. '
        + '409 SPORT_LEAGUE_NOT_SYNCED; PROVIDER_DOCUMENT_EVENT_REQUIRED for an event\'s kind asked with no event; PROVIDER_TAKES_NO_DOCUMENTS where the kind\'s provider\'s syncs do not start on a load; '
        + 'PROVIDER_DOCUMENT_SCOPE_NOT_NAMED where the Season or event has no id at the provider yet. Root admin only.',
      operationId: 'getSampleProviderDocument',
      querystring: schemaRef('NewestProviderDocumentQuery'),
      response: { 200: schemaRef('ProviderDocument'), ...errors(404, 409, 422) },
    },
    handler: handler.getSampleProviderDocument,
  });

  fastify.get('/sync-runs/:syncRunId', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'Read one provider sync run with its detailed diagnostics',
      description: 'One sync run\'s outcome plus its detailed diagnostics: the rows the sync changed, the ingestion job record, and the raw provider payload. The diagnostics are null before the run starts and once they are cleared, 30 days after submission; the run itself is kept a year. 404 when there is no such run.',
      operationId: 'getProviderSyncRun',
      params: {
        type: 'object',
        required: ['syncRunId'],
        properties: { syncRunId: { type: 'string', format: 'uuid' } },
      },
      response: { 200: schemaRef('ProviderSyncRunDetailDto'), ...errors(404) },
    },
    handler: handler.getSyncRun,
  });

  fastify.post('/events/:eventId/sync', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'Sync an event now',
      description: 'Queues one sync run per requested event-level feed for the event, read from its sport league\'s provider by the id the events sync gave it, and answers at once (202); the runs execute in a background job. '
        + '404 EVENT_NOT_FOUND, or SPORT_PROVIDER_NOT_FOUND when that provider is not running here; 409 EVENT_NOT_LINKED when no provider can read the event for a kind: the league\'s sync of that kind was turned off (`selectSyncProviders` with no provider league) while its events stay, or that sync\'s provider holds no id for the event and its Season none to read it by (an event the provider league it was switched to did not match); 409 EVENT_SYNC_KIND_UNAVAILABLE for a kind outside the event\'s syncKinds (#2238); 422 EVENT_SYNC_KINDS_READ_DIFFERENT_PROVIDERS for kinds whose syncs read different providers, to sync one at a time (#3288).' + ' ' + YEAR_CLOSED_REFUSAL,
      operationId: 'submitEventSync',
      params: {
        type: 'object',
        required: ['eventId'],
        properties: { eventId: { type: 'string', format: 'uuid' } },
      },
      body: schemaRef('EventSyncRequest'),
      response: { 202: schemaRef('ProviderManualSyncSubmissionResponse'), ...errors(404, 409, 422) },
    },
    handler: handler.submitEventSync,
  });

  fastify.post('/sport-leagues/:sportLeagueId/events-sync', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'Sync a sport league\'s events now',
      description: 'Queues the sport league\'s events sync as a background job, the same job its schedule queues every six hours, and answers it at once (202): the provider\'s events for each Season it reads (the named one, or the current Season and every later one), asked for by the provider\'s own id for the Season, become its events in that Season, and the ones already linked take the provider\'s name, venue, location and dates. '
        + 'The job records an EVENTS sync run with what it created, updated and skipped; follow it on Activity. When the league\'s sync is already waiting to run, answers that job. '
        + '404 SPORT_LEAGUE_NOT_FOUND, or SPORT_LEAGUE_SEASON_NOT_FOUND for a Season that is not the league\'s; 409 SPORT_LEAGUE_NOT_SYNCED when no provider syncs the league\'s events, SPORT_LEAGUE_SEASON_NOT_MAPPED when the provider has no id for the named Season.',
      operationId: 'syncLeagueEvents',
      params: {
        type: 'object',
        required: ['sportLeagueId'],
        properties: { sportLeagueId: { type: 'string', format: 'uuid' } },
      },
      body: schemaRef('LeagueEventsSyncRequest'),
      response: { 202: schemaRef('ActivityJobResponse'), ...errors(404, 409, 422) },
    },
    handler: async (request: FastifyRequest<{ Params: { sportLeagueId: string }; Body: LeagueEventsSyncRequest }>, reply: FastifyReply) => {
      const job = await opts.jobs.enqueueRequestReturning(await opts.leagueEventsSync.syncNowJob({
        sportLeagueId: request.params.sportLeagueId,
        sportLeagueSeasonId: request.body.sportLeagueSeasonId,
      }));
      const presented = onlyOne(await opts.activity.present([job]), 'presented job');
      return reply.code(202).send({ job: toActivityJobDto(presented) });
    },
  });

  fastify.post('/sport-leagues/:sportLeagueId/provider-remap', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'Re-map a sport league onto another provider league',
      description: 'Queues the sport league\'s re-map onto another provider league it is mapped to (#2032), as a background job, and answers it at once (202). '
        + 'The job checks the data rows the new provider league must have, matches the league\'s Games by their two teams and day, its players by the id the new provider states for them at the current one, and the games root admins confirmed on slots, and writes each match for the new provider league. '
        + 'What it cannot match is a finding: an ERROR the provider switch waits on, or a WARNING on a new-provider player for "map to". Run it again after fixing; each run resolves what it no longer finds. When the same re-map is already waiting to run, answers that job. '
        + 'The syncs re-mapped are those named, or every sync the league runs, and they must all read one provider league now (#3288). '
        + 'A provider league the sport league is not mapped to yet is mapped first, refused as choosing it for a sync is (404 PROVIDER_LEAGUE_NOT_FOUND, 422 PROVIDER_SPORT_MISMATCH, 409 PROVIDER_NOT_RUNNING); a mapping no switch follows is read by no sync. '
        + 'A provider league of a provider that names our own keys reads no feed and matches nothing: the job writes the league\'s own ids there (the identity mapping action\'s rows, each only where missing) and raises no finding (#3288). '
        + '404 SPORT_LEAGUE_NOT_FOUND; 422 PROVIDER_REMAP_KINDS_DIFFER for syncs that read different provider leagues now; 409 PROVIDER_REMAP_NOT_A_SWITCH when one of them syncs from no provider league, or they sync from that one.',
      operationId: 'queueProviderRemap',
      params: {
        type: 'object',
        required: ['sportLeagueId'],
        properties: { sportLeagueId: { type: 'string', format: 'uuid' } },
      },
      body: schemaRef('ProviderRemapRequest'),
      response: { 202: schemaRef('ActivityJobResponse'), ...errors(404, 409, 422) },
    },
    handler: async (request: FastifyRequest<{ Params: { sportLeagueId: string }; Body: ProviderRemapRequest }>, reply: FastifyReply) => {
      const job = await opts.jobs.enqueueRequestReturning(await opts.providerRemap.remapJob({
        sportLeagueId: request.params.sportLeagueId,
        syncProviderLeagueId: request.body.syncProviderLeagueId,
        syncKinds: request.body.syncKinds,
      }));
      const presented = onlyOne(await opts.activity.present([job]), 'presented job');
      return reply.code(202).send({ job: toActivityJobDto(presented) });
    },
  });
}
