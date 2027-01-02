/**
 * The Findings list (#3309), mounted at /api/v1/ingestion/findings: one read over the sync findings,
 * the background jobs that failed for good, or finished with failed items, and need a root admin, and the system emails we failed to send. Root admin only.
 */
import type { FastifyInstance } from 'fastify';
// Registers ErrorEnvelope, which this module's error responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
// Registers the named components these routes $ref.
import '@poolmaster/shared/dto/sync-findings.dto';
import type { FindingsListResponse } from '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { toFindingsRowDto } from '../../../mappers/sync-findings.mapper';
import { schemaComponentsPlugin } from '../../../plugins/schema-components';
import { FINDINGS_PAGE_READ_WHOLE } from './findings-reads-whole';
import { AccessRole } from '../../../plugins/route-access';
import type { FindingsService } from './findings-service';

export interface FindingsModuleOptions {
  findings: Pick<FindingsService, 'list'>;
}

export function findingsModule(fastify: FastifyInstance, opts: FindingsModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const envelope = schemaRef('ErrorEnvelope');

  fastify.get('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    readsWhole: FINDINGS_PAGE_READ_WHOLE,
    schema: {
      tags: ['Ingestion'],
      summary: 'List Findings',
      description: 'Every Findings row in one order (#3309): errors first, then warnings, then information only, each most recently seen first. A row is a sync finding with its sport league, event, Provider and the actions it offers now; a resolved one is deleted 90 days after it was resolved, and open and waived ones are kept; the findings about the overrides of one Game side, Game, field row or Season, as one row however many of its facts have findings (#3284 slices 7+8), which getAdminOverrideSubjectRow reads and its Remove and Keep act on together; a background job of a type whose failure needs a root admin that failed for good (an ERROR), or finished with some of its items not done (a WARNING: one row per job, never per item, #4495), and is still open, as its Activity row with Retry (retryActivityJob) and Close (closeActivityJob); or the system emails of one kind that failed on our side, as one row with how many and the newest error (#4595), which leaves once a later email of that kind is sent and is never a bounce or a spam report. Such a job leaves once it is run again, once a newer job of the same type and subject succeeds, or once it is closed. countProviderSyncFindings counts the rows marked needsAction. Nothing pages it.',
      operationId: 'listFindings',
      response: { 200: schemaRef('FindingsListResponse'), 401: envelope, 403: envelope, 429: envelope },
    },
  }, async (request, reply) => {
    const rows = await opts.findings.list();
    request.log.info({ action: 'ingestion.findings.listed', count: rows.length }, 'Listed Findings');
    const body: FindingsListResponse = { rows: rows.map(toFindingsRowDto) };
    return reply.send(body);
  });
}
