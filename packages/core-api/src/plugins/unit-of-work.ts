import fp from 'fastify-plugin';
import type { FastifyInstance, RouteHandlerMethod } from 'fastify';
import { ROUTE_UNIT_OF_WORK, unitOfWork } from '../core/unit-of-work';

/** Methods that only read: their handlers run with no unit of work, so a write in one throws. */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * `'own'`: the handler opens its units of work itself, around its writes, because it makes a
     * slow or outside call first (a password hash, a signing certificate fetch). Name the reason
     * next to it. Every write still runs in a unit of work: one made outside throws.
     */
    unitOfWork?: 'own';
  }
}

/**
 * Runs the handler of every POST, PUT, PATCH and DELETE route in one unit of work (#3005): its
 * writes commit together when it answers and roll back when it throws, before the error handler
 * answers. GET handlers run with none.
 *
 * Registered before any route, so `onRoute` sees each one as it is added.
 */
// eslint-disable-next-line @typescript-eslint/require-await -- registered like the other plugins.
async function unitOfWorkPlugin(fastify: FastifyInstance): Promise<void> {
  fastify.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    if (methods.every((method) => READ_METHODS.has(method))) return;
    if (route.config?.unitOfWork === 'own') return;
    const handler = route.handler as RouteHandlerMethod;
    route.handler = async function inUnitOfWork(request, reply) {
      // A route may answer a read method too: that request still runs with none.
      const answer = (): unknown => handler.call(this, request, reply);
      if (READ_METHODS.has(request.method)) return answer();
      return unitOfWork(fastify.prisma, () => Promise.resolve(answer()), ROUTE_UNIT_OF_WORK);
    };
  });
}

export const unitOfWorkRoutes = fp(unitOfWorkPlugin, {
  name: 'unit-of-work',
  fastify: '5.x',
});
