/**
 * Sync findings routes (#1999, league model 2), mounted at /api/v1/ingestion/sync-findings: the
 * root admin's Findings list, one finding, and the actions on one. Root admin only.
 */
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
// Registers ErrorEnvelope, which this module's error responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
// Registers the named components these routes $ref.
import '@poolmaster/shared/dto/sync-findings.dto';
import type { ChangeProviderSyncFindingStatusRequest, LinkProviderSyncFindingSlotRequest, MapProviderSyncFindingParticipantRequest, ProviderSyncFindingCountsResponseSchema } from '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { toProviderSyncFindingCountsDto, toProviderSyncFindingDto, toProviderSyncFindingSlotChoiceDto } from '../../../mappers/sync-findings.mapper';
import { requireAuthUser } from '../../../plugins/auth-guard';
import { errorResponses, schemaComponentsPlugin } from '../../../plugins/schema-components';
import { type ProviderSyncFindingService } from './provider-sync-finding-service';
import type { FindingsService } from './findings-service';
import { SYNC_FINDINGS_READ_WHOLE } from './findings-reads-whole';
import { AccessRole } from '../../../plugins/route-access';
import type { JobStarter } from '../../background-jobs/background-job-queue';

export interface SyncFindingsModuleOptions {
  syncFindings: ProviderSyncFindingService;
  /** The Findings read over sync findings and failed jobs (#3309), whose count the counts route answers. */
  findings: Pick<FindingsService, 'countNeedingAction'>;
  /** Starts the rating job a root admin's Re-run asks for (#3152); the service only builds it. */
  jobs: Pick<JobStarter, 'enqueueAll'>;
}

const FINDING_PARAMS = {
  type: 'object',
  required: ['findingId'],
  properties: { findingId: { type: 'string', format: 'uuid', description: 'The finding (ProviderSyncFindingDto.id).' } },
} as const;


export function syncFindingsModule(fastify: FastifyInstance, opts: SyncFindingsModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const errors = (...statuses: number[]) => errorResponses(401, 403, 429, ...statuses);

  fastify.get('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    readsWhole: SYNC_FINDINGS_READ_WHOLE,
    schema: {
      tags: ['Ingestion'],
      summary: 'List sync findings',
      description: 'Every sync finding kept, errors first, then warnings, then information only, each most recently seen first (#3308), each with its sport league, event, Provider and the actions it offers now (#1999). Nothing pages it: a resolved finding is deleted 90 days after it was resolved; open and waived ones are kept. Don\'t use for: one finding\'s page (getProviderSyncFinding).',
      operationId: 'listProviderSyncFindings',
      response: { 200: schemaRef('ProviderSyncFindingListResponse'), ...errors() },
    },
  }, async (request, reply) => {
    const findings = await opts.syncFindings.list();
    request.log.info({ action: 'ingestion.syncFindings.listed', count: findings.length }, 'Listed sync findings');
    return reply.send({ findings: findings.map(toProviderSyncFindingDto) });
  });

  fastify.get('/counts', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'Count sync findings that need an action',
      description: 'The Findings rows that need a root admin\'s action now, those listFindings marks needsAction: the sync findings OPEN as an ERROR or WARNING, the findings about the overrides of one of our rows counted once as the one row listFindings shows them as (#3284 slices 7+8), the background jobs that failed for good and need a root admin (#3309), and each kind of system email we failed to send, once however many failed (#4595). The total is the Findings menu\'s count (#3308), and each sport league\'s share is its Issues number on the Sports page (#3303), so they always agree; a failed job about no league and a kind of failed email count in withoutSportLeague. A fixed number of reads.',
      operationId: 'countProviderSyncFindings',
      response: { 200: schemaRef('ProviderSyncFindingCountsResponse'), ...errors() },
    },
  }, async (_request, reply) => {
    const body: z.infer<typeof ProviderSyncFindingCountsResponseSchema> = toProviderSyncFindingCountsDto(await opts.findings.countNeedingAction());
    return reply.send(body);
  });

  fastify.get<{ Params: { findingId: string } }>('/:findingId', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'Get a sync finding',
      description: 'One sync finding, as the Findings list has it. 404 SYNC_FINDING_NOT_FOUND. Don\'t use for: the Findings list (listProviderSyncFindings).',
      operationId: 'getProviderSyncFinding',
      params: FINDING_PARAMS,
      response: { 200: schemaRef('ProviderSyncFindingResponse'), ...errors(404) },
    },
  }, async (request, reply) => {
    return reply.send({ finding: toProviderSyncFindingDto(await opts.syncFindings.get(request.params.findingId)) });
  });

  fastify.post<{ Params: { findingId: string }; Body: ChangeProviderSyncFindingStatusRequest }>('/:findingId/status', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'Resolve, waive or reopen a sync finding',
      description: 'Takes one of the finding\'s offered actions: RESOLVE, WAIVE with a note, or REOPEN (#1999). '
        + '404 SYNC_FINDING_NOT_FOUND. 409 SYNC_FINDING_STATUS_CHANGED when the finding no longer holds seenStatus, as when a sync resolved it after the admin\'s read (#3022); 409 SYNC_FINDING_ACTION_NOT_OFFERED when the finding does not offer the action now. 422 SYNC_FINDING_WAIVE_NOTE_REQUIRED, its `details` a `SyncFindingWaiveNoteRefusalDetails` naming the field `waiveNote`, for WAIVE with no note.',
      operationId: 'changeProviderSyncFindingStatus',
      params: FINDING_PARAMS,
      body: schemaRef('ChangeProviderSyncFindingStatusRequest'),
      response: { 200: schemaRef('ProviderSyncFindingResponse'), ...errors(400, 404, 409, 422) },
    },
  }, async (request, reply) => {
    const finding = await opts.syncFindings.changeStatus(request.params.findingId, {
      action: request.body.action,
      seenStatus: request.body.seenStatus,
      waiveNote: request.body.waiveNote ?? null,
      userId: requireAuthUser(request).userId,
    });
    return reply.send({ finding: toProviderSyncFindingDto(finding) });
  });

  fastify.post<{ Params: { findingId: string }; Body: MapProviderSyncFindingParticipantRequest }>('/:findingId/participant-mapping', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'Map an unmapped participant finding to a participant',
      description: 'An OPEN UNMAPPED_PARTICIPANT finding\'s fix (#1999): maps the feed\'s participant id (providerValue) from its Provider to a participant of its sport league, as bindParticipantProviderMapping does, and resolves the finding. '
        + '404 SYNC_FINDING_NOT_FOUND or PARTICIPANT_NOT_FOUND. 409 SYNC_FINDING_ACTION_NOT_OFFERED when the finding does not offer MAP_PARTICIPANT now. 409 SYNC_FINDING_STATUS_CHANGED when a sync moved the finding while the mapping was written (#3022). 422 SYNC_FINDING_PARTICIPANT_OTHER_LEAGUE for a participant of another league.',
      operationId: 'mapProviderSyncFindingParticipant',
      params: FINDING_PARAMS,
      body: schemaRef('MapProviderSyncFindingParticipantRequest'),
      response: { 200: schemaRef('ProviderSyncFindingResponse'), ...errors(400, 404, 409, 422) },
    },
  }, async (request, reply) => {
    const finding = await opts.syncFindings.mapParticipant(request.params.findingId, {
      participantId: request.body.participantId,
      userId: requireAuthUser(request).userId,
    });
    return reply.send({ finding: toProviderSyncFindingDto(finding) });
  });

  fastify.get<{ Params: { findingId: string } }>('/:findingId/slot-choices', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'List the slots a tournament name finding can be linked to',
      description: 'What an OPEN SLOT_NAME_UNMATCHED finding\'s "link to existing" offers (#2011): every slot definition its sport league matches tournaments to by name through its mapping to the finding\'s Provider, by key, each with the names that already place a tournament on it. Read in a fixed number of queries. '
        + '404 SYNC_FINDING_NOT_FOUND. 409 SYNC_FINDING_ACTION_NOT_OFFERED when the finding does not offer LINK_SLOT now.',
      operationId: 'listProviderSyncFindingSlotChoices',
      params: FINDING_PARAMS,
      response: { 200: schemaRef('ProviderSyncFindingSlotChoiceListResponse'), ...errors(404, 409) },
    },
  }, async (request, reply) => {
    const slots = await opts.syncFindings.slotLinkChoices(request.params.findingId);
    return reply.send({ slots: slots.map(toProviderSyncFindingSlotChoiceDto) });
  });

  fastify.post<{ Params: { findingId: string } }>('/:findingId/rerun-ratings', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'Re-run a sport league\'s player ratings from a finding',
      description: 'An OPEN PLAYER_RATING_HISTORY_MISSING finding\'s fix (#2028): queues its sport league\'s rating job, one waiting at a time, and answers the finding as it is. The finding stays OPEN until a rating run finds the team\'s history. '
        + '404 SYNC_FINDING_NOT_FOUND. 409 SYNC_FINDING_ACTION_NOT_OFFERED when the finding does not offer RERUN_RATINGS now.',
      operationId: 'rerunProviderSyncFindingRatings',
      params: FINDING_PARAMS,
      response: { 200: schemaRef('ProviderSyncFindingResponse'), ...errors(404, 409) },
    },
  }, async (request, reply) => {
    const { finding, job } = await opts.syncFindings.rerunRatingsJob(request.params.findingId, { userId: requireAuthUser(request).userId });
    await opts.jobs.enqueueAll([job]);
    return reply.send({ finding: toProviderSyncFindingDto(finding) });
  });

  fastify.post<{ Params: { findingId: string }; Body: LinkProviderSyncFindingSlotRequest }>('/:findingId/slot-link', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'Link a tournament name finding to an existing slot',
      description: 'An OPEN SLOT_NAME_UNMATCHED finding\'s fix, "link to existing" (#2011): adds the tournament\'s normalized name (providerValue) as a NAME_PATTERN mapping of the chosen slot definition and resolves the finding; the next events sync links the tournament there. There is no "create new": slot definitions are set by migration. '
        + '404 SYNC_FINDING_NOT_FOUND, or SLOT_DEFINITION_NOT_FOUND for a slot listProviderSyncFindingSlotChoices does not offer. 409 SYNC_FINDING_ACTION_NOT_OFFERED when the finding does not offer LINK_SLOT now, SLOT_NAME_PATTERN_TAKEN when the name already places a tournament, or SYNC_FINDING_STATUS_CHANGED when a sync moved the finding while the link was written (#3022).',
      operationId: 'linkProviderSyncFindingSlot',
      params: FINDING_PARAMS,
      body: schemaRef('LinkProviderSyncFindingSlotRequest'),
      response: { 200: schemaRef('ProviderSyncFindingResponse'), ...errors(400, 404, 409) },
    },
  }, async (request, reply) => {
    const finding = await opts.syncFindings.linkSlot(request.params.findingId, {
      slotDefinitionId: request.body.slotDefinitionId,
      userId: requireAuthUser(request).userId,
    });
    return reply.send({ finding: toProviderSyncFindingDto(finding) });
  });
}
