import type { FastifyInstance } from 'fastify';
// Registers ServiceVersionResponse, which this module's route $refs (#192).
import '@poolmaster/shared/dto/version.dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { createVersionHandlers } from './handler';
import type { VersionService } from './service';
import { AccessRole, PublicReason } from '../../plugins/route-access';

export interface VersionModuleOptions {
  readonly operationId?: string;
  readonly versionService: VersionService;
}

export function versionModule(
  fastify: FastifyInstance,
  options: VersionModuleOptions,
): void {
  void fastify.register(schemaComponentsPlugin);

  const handler = createVersionHandlers(options.versionService);

  fastify.get('/', {
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA },
    schema: {
      tags: ['Version'],
      summary: 'Get service version metadata',
      description:
        'Returns non-secret deployment metadata for the core API service so QA and operators can diagnose stale releases, SHA mismatches, and build provenance.',
      operationId: options.operationId ?? 'getVersion',
      response: { 200: schemaRef('ServiceVersionResponse') },
    },
    handler: handler.getVersion,
  });
}
