/**
 * Ingestion route handlers (#205). Each extracts the request, delegates to IngestionService, and
 * maps the result through `mappers/ingestion.mapper.ts`.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  ProviderDocumentHeaderSchema,
  ProviderDocumentSchema,
  UpdateProviderLeagueRequestSchema,
  type CreateProviderLeagueRequest,
  type ProviderCreatedResponse,
  type ProviderDocumentLoadResponse,
  type NewestProviderDocumentQuery,
  type ProviderDocumentWire,
  type EventSyncRequest,
  type UpdateProviderLeagueRequest,
  type UpdateProviderRequest,
} from '@poolmaster/shared/dto';
import { type ProviderSettingsService } from './provider-settings-service';
import { requireCurrentShapeVersion, type ProviderDocumentService } from './provider-document-service';
import type { IngestionService } from './ingestion-service';
import {
  ProviderSyncRunNotFoundError,
} from './ingestion-service';
import { sendError, sendValidationIssues } from '../../core/error-handler';
import { requireAuthUser } from '../../plugins/auth-guard';
import {
  toProviderLeagueDto,
  toProviderSettingsDto,
  toProviderManualSyncSubmissionResponse,
  toProviderListResponse,
  toProviderSyncRunDetailDto,
} from '../../mappers';

import type { NewestProviderDocumentReader } from './newest-provider-document';
import type { SampleProviderDocumentReader } from './sample-provider-document';

/** The ingestion route handlers; each calls its service. */
export function createIngestionHandlers(
  ingestionService: IngestionService,
  providerSettings: ProviderSettingsService,
  providerDocuments: Pick<ProviderDocumentService, 'load'>,
  newestProviderDocuments: Pick<NewestProviderDocumentReader, 'read'>,
  sampleProviderDocuments: Pick<SampleProviderDocumentReader, 'read'>,
) {
  return {
    listProviders,
    updateProvider,
    updateProviderLeague,
    createProviderLeague,
    createTestDataProvider,
    loadProviderDocument,
    getNewestProviderDocument,
    getSampleProviderDocument,
    getSyncRun,
    submitEventSync,
  };

  async function listProviders(request: FastifyRequest, reply: FastifyReply) {
    const logger = request.contextLogger;
    logger.debug('Listing providers');
    const providers = await ingestionService.listProviders();
    logger.info({ count: providers.length }, 'Listed providers');
    return reply.send(toProviderListResponse(providers));
  }

  async function updateProvider(
    request: FastifyRequest<{ Params: { providerId: string }; Body: UpdateProviderRequest }>,
    reply: FastifyReply,
  ) {
    const saved = await providerSettings.updateProvider(request.params.providerId, request.body);
    return reply.send({ provider: toProviderSettingsDto(saved.provider, saved.webhookSecretSet) });
  }

  async function createTestDataProvider(_request: FastifyRequest, reply: FastifyReply) {
    const response: ProviderCreatedResponse = await providerSettings.createTestDataProvider();
    return reply.send(response);
  }

  async function createProviderLeague(
    request: FastifyRequest<{ Params: { providerId: string }; Body: CreateProviderLeagueRequest }>,
    reply: FastifyReply,
  ) {
    const saved = await providerSettings.createLeague(request.params.providerId, request.body);
    return reply.code(201).send({ league: toProviderLeagueDto(saved) });
  }

  /**
   * The body is checked here against the document schema, the one definition of a document: the
   * route attaches the published schema's own verdict instead of answering with it, so a document
   * in another shape version is refused by its code before its content is read.
   */
  async function loadProviderDocument(request: FastifyRequest<{ Body: ProviderDocumentWire }>, reply: FastifyReply) {
    const header = ProviderDocumentHeaderSchema.safeParse(request.body);
    if (header.success) requireCurrentShapeVersion(header.data);
    const parsed = ProviderDocumentSchema.safeParse(request.body);
    if (!parsed.success) {
      // The issues ride as details, so the load screen lists where each problem is in the document.
      return sendValidationIssues(reply, 'FST_ERR_VALIDATION', parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '), parsed.error);
    }
    const loaded = await providerDocuments.load(parsed.data, requireAuthUser(request).userId);
    const response: ProviderDocumentLoadResponse = loaded;
    return reply.code(202).send(response);
  }

  async function getNewestProviderDocument(request: FastifyRequest<{ Querystring: NewestProviderDocumentQuery }>, reply: FastifyReply) {
    const { sportLeagueId, kind, sportEventId, sportLeagueSeasonId } = request.query;
    const response: ProviderDocumentWire = await newestProviderDocuments.read({ sportLeagueId, kind, sportEventId: sportEventId ?? null, sportLeagueSeasonId: sportLeagueSeasonId ?? null });
    return reply.send(response);
  }

  async function getSampleProviderDocument(request: FastifyRequest<{ Querystring: NewestProviderDocumentQuery }>, reply: FastifyReply) {
    const { sportLeagueId, kind, sportEventId, sportLeagueSeasonId } = request.query;
    const response: ProviderDocumentWire = await sampleProviderDocuments.read({ sportLeagueId, kind, sportEventId: sportEventId ?? null, sportLeagueSeasonId: sportLeagueSeasonId ?? null });
    return reply.send(response);
  }

  async function updateProviderLeague(
    request: FastifyRequest<{ Params: { providerId: string; providerLeagueId: string }; Body: UpdateProviderLeagueRequest }>,
    reply: FastifyReply,
  ) {
    // Fastify has checked the structure against the published schema; what is left for zod is the
    // rules that schema cannot carry: at least one setting, and one expected gap a sync kind.
    const parsed = UpdateProviderLeagueRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, 400, 'FST_ERR_VALIDATION', parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '));
    }
    const saved = await providerSettings.updateLeague(request.params.providerId, request.params.providerLeagueId, parsed.data);
    return reply.send({ league: toProviderLeagueDto(saved) });
  }

  async function getSyncRun(
    request: FastifyRequest<{ Params: { syncRunId: string } }>,
    reply: FastifyReply,
  ) {
    const logger = request.contextLogger;
    const { syncRunId } = request.params;
    logger.debug({ syncRunId }, 'Reading provider sync run');
    try {
      const run = await ingestionService.getSyncRun(syncRunId);
      logger.info({ syncRunId, hasDetails: run.details !== null }, 'Read provider sync run');
      return reply.send(toProviderSyncRunDetailDto(run));
    } catch (err) {
      if (err instanceof ProviderSyncRunNotFoundError) {
        logger.warn({ syncRunId }, 'Provider sync run not found');
        return sendError(reply, 404, 'SYNC_RUN_NOT_FOUND', err.message);
      }
      throw err;
    }
  }

  async function submitEventSync(
    request: FastifyRequest<{
      Params: { eventId: string };
      Body: EventSyncRequest;
    }>,
    reply: FastifyReply,
  ) {
    const { userId: rootAdminUserId, email: rootAdminEmail } = requireAuthUser(request);
    const logger = request.contextLogger;
    const { eventId } = request.params;
    logger.debug({ eventId, requestedKinds: request.body.kinds }, 'Running manual event sync');

    // The route's schema requires a kind, and the actor is the signed-in root admin, so the sync
    // request's own checks (`normalizeSyncRequest`) never refuse one made here.
    const result = await ingestionService.syncSportEvent(eventId, request.body.kinds, rootAdminUserId, rootAdminEmail);
    return reply.code(202).send(toProviderManualSyncSubmissionResponse(result));
  }
}
