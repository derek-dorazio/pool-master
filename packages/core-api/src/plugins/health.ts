import type { FastifyInstance } from 'fastify';
import { RouteAccess } from './route-access';

export function healthPlugin(fastify: FastifyInstance): void {
  fastify.get('/health', { config: { access: RouteAccess.PUBLIC } }, () => {
    return { status: 'ok', service: 'core-api' };
  });
}
