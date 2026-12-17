import fp from 'fastify-plugin';
import type { FastifyInstance, RouteHandlerMethod } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { ServerBusyError, unitOfWork, type UnitOfWorkLimits } from '../core/unit-of-work';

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
 * A handler's own refusal (an answer of 400 or above that it sent rather than threw), carried out of
 * the unit of work so the writes made before it roll back.
 */
class AnsweredRefusal extends Error {
  constructor(readonly returned: unknown) {
    super('The handler answered a refusal');
    this.name = 'AnsweredRefusal';
  }
}

/** The client each write route's unit of work opens its transaction on, and its limits: the app's, from index.ts. */
export interface UnitOfWorkRoutesOptions {
  prisma: PrismaClient;
  /** `ROUTE_UNIT_OF_WORK` in the app; a test of the limits passes short ones. */
  limits: UnitOfWorkLimits;
}

/**
 * Runs the handler of every POST, PUT, PATCH and DELETE route in one unit of work (#3005): its
 * writes commit together when it answers with success, and roll back when it throws or answers a
 * refusal (status 400 or above) itself, as a handler that catches its service's error does. GET
 * handlers run with none.
 *
 * Registered before any route, so `onRoute` sees each one as it is added.
 */
// eslint-disable-next-line @typescript-eslint/require-await -- registered like the other plugins.
async function unitOfWorkPlugin(fastify: FastifyInstance, opts: UnitOfWorkRoutesOptions): Promise<void> {
  fastify.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    if (methods.every((method) => READ_METHODS.has(method))) return;
    // A POST declared to change nothing runs as a read does: with no unit of work, so a write in it
    // throws (#3274). The API document's `x-changes-nothing` comes from the same declaration.
    if (route.changesNothing === true) return;
    if (route.config?.unitOfWork === 'own') return;
    const handler = route.handler as RouteHandlerMethod;
    route.handler = async function inUnitOfWork(request, reply) {
      // A route may answer a read method too: that request still runs with none.
      const answer = (): unknown => handler.call(this, request, reply);
      if (READ_METHODS.has(request.method)) return answer();
      // A handler that sends its own reply (`reply.code(201).send(body)`) is held to the commit
      // too: what it sent goes out once the writes have committed, and not at all on a rollback.
      // A reply is a thenable that settles once it is sent, which a held reply never is before the
      // commit: while held, it settles at once, so a handler returning `reply` returns.
      let held: { payload: unknown } | undefined;
      reply.send = (payload?: unknown) => {
        held = { payload };
        return reply;
      };
      reply.then = (fulfilled) => { fulfilled(); };
      let returned: unknown;
      try {
        returned = await unitOfWork(opts.prisma, async () => {
          const answered = await answer();
          if (reply.statusCode >= 400) throw new AnsweredRefusal(answered);
          return answered;
        }, opts.limits);
      } catch (error) {
        // A unit that could not get its lock or connection in time: the client tries again shortly (#3071).
        if (error instanceof ServerBusyError) void reply.header('Retry-After', String(error.retryAfterSeconds));
        if (!(error instanceof AnsweredRefusal)) throw error;
        returned = error.returned;
      } finally {
        // Dropping the overrides puts the Reply's own methods back.
        Reflect.deleteProperty(reply, 'send');
        Reflect.deleteProperty(reply, 'then');
      }
      if (held === undefined) return returned;
      return reply.send(held.payload);
    };
  });
}

export const unitOfWorkRoutes = fp(unitOfWorkPlugin, {
  name: 'unit-of-work',
  fastify: '5.x',
});
