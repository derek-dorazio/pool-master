import type { FastifyInstance } from 'fastify';
// Registers HealthResponse, which the route refs.
import '@poolmaster/shared/dto/version.dto';
import type { HealthResponse } from '@poolmaster/shared/dto/version.dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { AccessRole, PublicReason } from './route-access';
import { schemaComponentsPlugin } from './schema-components';

export function healthPlugin(fastify: FastifyInstance): void {
  void fastify.register(schemaComponentsPlugin);

  fastify.get('/health', {
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA },
    schema: {
      tags: ['Version'],
      summary: 'Check the service answers',
      description: 'The load balancer\'s health check: answers ok whenever the service is up. Reads nothing.',
      operationId: 'getHealth',
      response: { 200: schemaRef('HealthResponse') },
    },
  }, (): HealthResponse => ({ status: 'ok', service: 'core-api' }));
}
