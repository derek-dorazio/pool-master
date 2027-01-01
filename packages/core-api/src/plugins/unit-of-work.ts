import fp from 'fastify-plugin';
import type { FastifyInstance, RouteHandlerMethod } from 'fastify';
import type { UnitOfWork, UserRepository } from '@poolmaster/shared/db';
import type { ApiErrorCode } from '@poolmaster/contract';
import { namingUnitsOfWork, ServerBusyError } from '../core/unit-of-work';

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
    /**
     * Whether this request deletes the signed-in actor's own account: its unit then holds the
     * actor's row as the delete does, `FOR UPDATE`, rather than with the key share every other
     * write takes first (#3580).
     */
    deletesOwnAccount?: (request: FastifyRequest) => boolean;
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

/**
 * What each write route's handler runs in: the root's route unit of work, which carries its limits
 * (`timeout.requestTransaction` of the system config in the app; a test of the limits builds one with short ones).
 */
export interface UnitOfWorkRoutesOptions {
  unitOfWork: UnitOfWork;
  /** The owner of the account rows, whose hold on the signed-in actor's row opens each unit (#3580). */
  actors: Pick<UserRepository, 'holdActor'>;
}

/**
 * A signed-in request whose account is gone: deleted while its access token still lives, or by a
 * delete it waited behind. It answers 401, as an expired token does, and writes nothing (#3580).
 */
function actorGone(): Error {
  return Object.assign(new Error('The signed-in account no longer exists'), {
    statusCode: 401,
    code: 'AUTH_ACCESS_TOKEN_INVALID' satisfies ApiErrorCode,
  });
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
    const deletesOwnAccount = route.config?.deletesOwnAccount;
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
        // Its units of work are named by the route, for the report of a slow one (#3739).
        returned = await namingUnitsOfWork({ entry: 'route', name: `${request.method} ${request.routeOptions.url ?? 'unmatched'}` }, () => opts.unitOfWork.run(async () => {
          // The unit's first lock, where a signed-in actor sends the write: the actor's own row,
          // key share, so the actor's delete waits for this unit and a write behind a delete finds
          // the account gone instead of failing an insert that names it (#3580).
          const actor = request.authUser;
          if (actor !== undefined) {
            const purpose = deletesOwnAccount?.(request) === true ? 'DELETE_OWN_ACCOUNT' : 'WRITE';
            if (!(await opts.actors.holdActor(actor.userId, purpose))) throw actorGone();
          }
          const answered = await answer();
          if (reply.statusCode >= 400) throw new AnsweredRefusal(answered);
          return answered;
        }));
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
