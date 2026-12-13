import { type FastifyInstance, type RouteOptions } from 'fastify';
import { RouteAccess } from '../../../packages/core-api/src/plugins/route-access';
import { authGuard } from '../../../packages/core-api/src/plugins/auth-guard';
import '@poolmaster/shared/dto/errors.dto';
import { schemaComponentsPlugin } from '../../../packages/core-api/src/plugins/schema-components';
import { buildTestFastify } from '../../support/test-fastify';

process.env.JWT_SECRET = 'poolmaster-dev-secret-change-in-production';

// #2818 — the API documents which routes need a session: the auth guard marks each public route's
// operation as needing none, and gives every other route the 401 it answers without one, as each
// route is declared, so no route's own schema has to remember either.

const ownUnauthorized = { $ref: 'ErrorEnvelope#', description: 'its own' };

async function buildApp(): Promise<{ app: FastifyInstance; responses: (url: string) => Record<string, unknown> | undefined; schemas: (url: string) => { response?: Record<string, unknown>; security?: unknown } | undefined; shared: Record<string, unknown> }> {
  const app = buildTestFastify();
  const routes = new Map<string, RouteOptions>();
  app.addHook('onRoute', (route) => { if (route.method !== 'HEAD') routes.set(route.url, route); });
  await app.register(schemaComponentsPlugin);
  await app.register(authGuard);
  const shared = { 200: { type: 'object' } };
  app.get('/api/v1/private', { schema: { response: shared } }, async () => ({}));
  app.get('/api/v1/private-too', { schema: { response: shared } }, async () => ({}));
  app.get('/api/v1/own-401', { schema: { response: { 200: { type: 'object' }, 401: ownUnauthorized } } }, async () => ({}));
  app.get('/api/v1/no-response-map', async () => ({}));
  const publicAccess = { access: RouteAccess.PUBLIC };
  app.get('/api/v1/plans', { config: publicAccess, schema: { response: { 200: { type: 'object' } } } }, async () => ({}));
  app.get('/api/v1/invitations/:inviteCode', { config: publicAccess, schema: { response: { 200: { type: 'object' } } } }, async () => ({}));
  app.post('/api/v1/client-logs', { config: { access: RouteAccess.PUBLIC_OPTIONAL_SESSION }, schema: { response: { 204: { type: 'null' } } } }, async () => null);
  app.post('/api/v1/auth/logout', { config: publicAccess }, async () => ({}));
  // A global object any signed-in user may read still needs a session, so it documents the 401.
  app.get('/api/v1/events/:eventId', { config: { access: RouteAccess.ANY_SIGNED_IN_USER }, schema: { response: { 200: { type: 'object' } } } }, async () => ({}));
  await app.ready();
  const schemas = (url: string) => routes.get(url)?.schema as { response?: Record<string, unknown>; security?: unknown } | undefined;
  const responses = (url: string) => schemas(url)?.response;
  return { app, responses, schemas, shared };
}

describe('auth guard documents the session it requires', () => {
  it('adds a 401 to every route that needs a session, without writing into a response map routes share', async () => {
    const { app, responses, shared } = await buildApp();
    expect(responses('/api/v1/private')?.[401]).toBeDefined();
    expect(responses('/api/v1/private-too')?.[401]).toBeDefined();
    expect(shared).not.toHaveProperty('401');
    await app.close();
  });

  it('keeps a route\'s own 401, and leaves a route with no response map undocumented', async () => {
    const { app, responses } = await buildApp();
    expect(responses('/api/v1/own-401')?.[401]).toBe(ownUnauthorized);
    expect(responses('/api/v1/no-response-map')).toBeUndefined();
    await app.close();
  });

  it('marks a route that declares public access, with or without a path parameter, as needing no session, and adds it no 401', async () => {
    const { app, responses, schemas } = await buildApp();
    expect(responses('/api/v1/plans')).not.toHaveProperty('401');
    expect(responses('/api/v1/invitations/:inviteCode')).not.toHaveProperty('401');
    expect(schemas('/api/v1/plans')?.security).toEqual([]);
    expect(schemas('/api/v1/invitations/:inviteCode')?.security).toEqual([]);
    expect(schemas('/api/v1/private')?.security).toBeUndefined();
    await app.close();
  });

  it('documents the 401 on a route any signed-in user may read, since it still needs a session', async () => {
    const { app, responses, schemas } = await buildApp();
    expect(responses('/api/v1/events/:eventId')?.[401]).toBeDefined();
    expect(schemas('/api/v1/events/:eventId')?.security).toBeUndefined();
    await app.close();
  });

  it('marks a public route that reads a session when one is sent as taking one optionally', async () => {
    const { app, schemas } = await buildApp();
    expect(schemas('/api/v1/client-logs')?.security).toEqual([{}, { BearerAuth: [] }]);
    await app.close();
  });

  it('marks a public route with no schema of its own as needing no session', async () => {
    const { app, schemas } = await buildApp();
    expect(schemas('/api/v1/auth/logout')?.security).toEqual([]);
    await app.close();
  });
});
