import type { FastifyInstance } from 'fastify';
import { AccessRole, PublicReason } from './route-access';

export function healthPlugin(fastify: FastifyInstance): void {
  fastify.get('/health', { access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA }}, () => {
    return { status: 'ok', service: 'core-api' };
  });
}
