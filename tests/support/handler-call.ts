import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AuthUser } from '../../packages/core-api/src/plugins/auth-guard';
import { asFastifyReply, asFastifyRequest, asRouteRequest } from './fastify-doubles';
import { fakeLogger } from './fake-logger';
import { errorAnsweringServer } from './api-error-definitions';
import type { SquadActor } from '../../packages/core-api/src/modules/squads/squad-actor';

/**
 * Calling a route handler with no Fastify app (#1482): a stub request carrying only the fields
 * the handler reads, and a reply that records the status, headers and body it was given.
 */
export interface RecordedReply {
  statusCode: number;
  body: unknown;
  headers: Record<string, unknown>;
}

function replyDouble(): { reply: FastifyReply; recorded: RecordedReply } {
  const recorded: RecordedReply = { statusCode: 200, body: undefined, headers: {} };
  const reply: FastifyReply = asFastifyReply({
    // What `sendError` answers a refusal through, as the app's own instance carries it (#4434).
    server: errorAnsweringServer,
    get statusCode() {
      return recorded.statusCode;
    },
    code: jest.fn((status: number) => {
      recorded.statusCode = status;
      return reply;
    }),
    status: jest.fn((status: number) => {
      recorded.statusCode = status;
      return reply;
    }),
    header: jest.fn((name: string, value: unknown) => {
      recorded.headers[name.toLowerCase()] = value;
      return reply;
    }),
    send: jest.fn((body?: unknown) => {
      recorded.body = body;
      return reply;
    }),
  });
  return { reply, recorded };
}

/** A signed-in caller, a root admin only when asked. */
export function authUser(userId = 'user-1', overrides: Partial<AuthUser> = {}): AuthUser {
  return { userId, email: `${userId}@example.test`, isRootAdmin: false, sessionId: 'session-1', ...overrides };
}

export interface StubRequest {
  params?: unknown;
  query?: unknown;
  body?: unknown;
  headers?: Record<string, string | undefined>;
  ip?: string;
  authUser?: AuthUser;
  /** The team actor a team gate resolved (#2410), on a request to a team route. */
  squadActor?: SquadActor;
}

/** A request with a logger on it, as Fastify gives every request. */
export function stubRequest(fields: StubRequest = {}): FastifyRequest {
  const log = fakeLogger();
  return asFastifyRequest({ id: 'req-1', method: 'POST', url: '/api/v1/test', routeOptions: { url: '/api/v1/test' }, ip: '127.0.0.1', headers: {}, ...fields, log, contextLogger: log, server: errorAnsweringServer });
}

/**
 * Runs `handler` and answers what it sent: the status (200 unless set), the body (the reply's,
 * or what the handler returned when it returns its answer instead) and the headers. The stub
 * request stands in for the handler's own route request type. A test often picks its handler
 * from a union (`handlers[name]`), so callHandler takes any route's: the only request type they
 * all accept is `never`, and that is the type the stub is given here.
 */
export async function callHandler(handler: (request: never, reply: FastifyReply) => unknown, request: FastifyRequest): Promise<RecordedReply> {
  const { reply, recorded } = replyDouble();
  const returned: unknown = await handler(asRouteRequest(request), reply);
  if (recorded.body === undefined && returned !== reply) recorded.body = returned;
  return recorded;
}
