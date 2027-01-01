import { type FastifyInstance, type RouteOptions } from 'fastify';
import { AccessRole, PublicReason, ScopeKind, type AccessScope } from '../../../packages/core-api/src/plugins/route-access';
import { authGuard } from '../../../packages/core-api/src/plugins/auth-guard';
import '@poolmaster/shared/dto/errors.dto';
import { schemaComponentsPlugin } from '../../../packages/core-api/src/plugins/schema-components';
import { buildTestFastify } from '../../support/test-fastify';
import { TEST_JWT_CREDENTIAL } from '../../support/system-config';

// #2818, #3161 — the API documents who may call each route: the auth guard writes its roles into
// the spec, marks each route open without a session as needing none, and gives every other route
// the 401 it answers without one, as each route is declared, so no route's own schema has to
// remember any of it. And it refuses to start on a route that declares no access.

/** A league scope that is never asked: these tests only declare routes. */
const league: AccessScope<ScopeKind.LEAGUE> = { kind: ScopeKind.LEAGUE, authorize: () => Promise.resolve() };
const signedIn = { access: { roles: [AccessRole.SIGNED_IN] } } as const;

const ownUnauthorized = { $ref: 'ErrorEnvelope#', description: 'its own' };

async function buildApp(): Promise<{ app: FastifyInstance; responses: (url: string) => Record<string, unknown> | undefined; schemas: (url: string) => { response?: Record<string, unknown>; security?: unknown; description?: string; 'x-roles'?: unknown; 'x-no-screen'?: unknown; 'x-changes-nothing'?: unknown; 'x-query-ceiling'?: unknown; 'x-reads-whole'?: unknown } | undefined; shared: Record<string, unknown> }> {
  const app = buildTestFastify();
  const routes = new Map<string, RouteOptions>();
  app.addHook('onRoute', (route) => { if (route.method !== 'HEAD') routes.set(route.url, route); });
  await app.register(schemaComponentsPlugin);
  await app.register(authGuard, { jwtSecret: TEST_JWT_CREDENTIAL });
  const shared = { 200: { type: 'object' } };
  app.get('/api/v1/private', { ...signedIn, schema: { response: shared } }, async () => ({}));
  app.get('/api/v1/private-too', { ...signedIn, schema: { response: shared } }, async () => ({}));
  app.get('/api/v1/own-401', { ...signedIn, schema: { response: { 200: { type: 'object' }, 401: ownUnauthorized } } }, async () => ({}));
  app.get('/api/v1/no-response-map', signedIn, async () => ({}));
  const referenceData = { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA } as const;
  app.get('/api/v1/plans', { access: referenceData, schema: { response: { 200: { type: 'object' } } } }, async () => ({}));
  app.get('/api/v1/invitations/:inviteCode', { access: { roles: [AccessRole.INVITE_HOLDER] }, schema: { response: { 200: { type: 'object' } } } }, async () => ({}));
  app.post('/api/v1/client-logs', { access: { roles: [AccessRole.PUBLIC], reason: PublicReason.OPTIONAL_SESSION }, schema: { response: { 204: { type: 'null' } } } }, async () => null);
  app.post('/api/v1/auth/logout', { access: { roles: [AccessRole.PUBLIC], reason: PublicReason.CREDENTIAL_IN_REQUEST } }, async () => ({}));
  // A global object any signed-in user may read still needs a session, so it documents the 401.
  app.get('/api/v1/events/:eventId', { ...signedIn, schema: { response: { 200: { type: 'object' } } } }, async () => ({}));
  app.post('/api/v1/leagues/:id/contests', { access: { roles: [AccessRole.COMMISSIONER], scope: league }, schema: { description: 'Create a contest.' } }, async () => ({}));
  app.get('/api/v1/users/:userId', { access: { roles: [AccessRole.ROOT_ADMIN] }, schema: { description: 'Read a user.' } }, async () => ({}));
  // #3261 — a route kept on purpose with no screen declares it; one keep is permanent, one lasts until a ticket decides.
  app.get('/api/v1/kept', { ...signedIn, noScreen: { decision: '#1', why: 'It is the audit.' }, schema: { description: 'Read the audit.' } }, async () => ({}));
  // #3274 — a POST that changes nothing declares it, and the spec says so.
  app.post('/api/v1/preview', { ...signedIn, changesNothing: true, schema: { description: 'Preview the screen.' } }, async () => ({}));
  // #3830 — a write route over the query budget declares its ceiling, and the spec says so.
  app.patch('/api/v1/field', { ...signedIn, queryCeiling: { statements: 40, why: 'It writes each row of the field.' }, schema: { description: 'Save the field.' } }, async () => ({}));
  // #2825 — a root admin grid that loads a whole table on purpose declares it, and the spec says so.
  app.get('/api/v1/customers/users', { access: { roles: [AccessRole.ROOT_ADMIN] }, readsWhole: { table: 'users', why: 'the grid filters in the browser (a decision).' }, schema: { description: 'List every user.' } }, async () => ({}));
  app.put('/api/v1/kept-for-now', { ...signedIn, noScreen: { decision: '#1', why: 'It is the only writer.', until: '#2' }, schema: { description: 'Save the set.' } }, async () => ({}));
  await app.ready();
  const schemas = (url: string) => routes.get(url)?.schema as { response?: Record<string, unknown>; security?: unknown; description?: string; 'x-roles'?: unknown; 'x-no-screen'?: unknown; 'x-changes-nothing'?: unknown; 'x-query-ceiling'?: unknown; 'x-reads-whole'?: unknown } | undefined;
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

  it('writes each route\'s roles into the spec as x-roles and its description, with root admins where a league role admits them', async () => {
    const { app, schemas } = await buildApp();
    expect(schemas('/api/v1/leagues/:id/contests')?.['x-roles']).toEqual([AccessRole.COMMISSIONER, AccessRole.ROOT_ADMIN]);
    expect(schemas('/api/v1/leagues/:id/contests')?.description).toBe('Create a contest. Who may call: COMMISSIONER, ROOT_ADMIN.');
    expect(schemas('/api/v1/users/:userId')?.['x-roles']).toEqual([AccessRole.ROOT_ADMIN]);
    expect(schemas('/api/v1/plans')?.['x-roles']).toEqual([AccessRole.PUBLIC]);
    await app.close();
  });

  it('writes a kept route\'s decision into the spec as x-no-screen and one generated sentence of its description', async () => {
    const { app, schemas } = await buildApp();
    expect(schemas('/api/v1/kept')?.['x-no-screen']).toEqual({ decision: '#1', why: 'It is the audit.' });
    expect(schemas('/api/v1/kept')?.description).toBe('Read the audit. No screen calls this route. Kept on purpose (#1): It is the audit. Who may call: SIGNED_IN.');
    await app.close();
  });

  it('names the ticket that ends a keep that holds only for now', async () => {
    const { app, schemas } = await buildApp();
    expect(schemas('/api/v1/kept-for-now')?.['x-no-screen']).toEqual({ decision: '#1', why: 'It is the only writer.', until: '#2' });
    expect(schemas('/api/v1/kept-for-now')?.description).toBe('Save the set. No screen calls this route. Kept on purpose (#1): It is the only writer. Until #2 decides. Who may call: SIGNED_IN.');
    await app.close();
  });

  it('writes a write route\'s declared query ceiling into the spec as x-query-ceiling and one generated sentence of its description (#3830)', async () => {
    const { app, schemas } = await buildApp();
    expect(schemas('/api/v1/field')?.['x-query-ceiling']).toEqual({ statements: 40, why: 'It writes each row of the field.' });
    expect(schemas('/api/v1/field')?.description).toBe('Save the field. It may make up to 40 database queries, over the per-request budget of 26: It writes each row of the field. Who may call: SIGNED_IN.');
    expect(schemas('/api/v1/leagues/:id/contests')).not.toHaveProperty('x-query-ceiling');
    await app.close();
  });

  it('writes a root admin read\'s declared whole read into the spec as x-reads-whole and one generated sentence of its description (#2825)', async () => {
    const { app, schemas } = await buildApp();
    expect(schemas('/api/v1/customers/users')?.['x-reads-whole']).toEqual({ table: 'users', why: 'the grid filters in the browser (a decision).' });
    expect(schemas('/api/v1/customers/users')?.description).toBe('List every user. It reads every row of users on purpose: the grid filters in the browser (a decision). Who may call: ROOT_ADMIN.');
    expect(schemas('/api/v1/users/:userId')).not.toHaveProperty('x-reads-whole');
    await app.close();
  });

  it('marks a POST declared to change nothing as x-changes-nothing, and a write route that declares nothing without it', async () => {
    const { app, schemas } = await buildApp();
    expect(schemas('/api/v1/preview')?.['x-changes-nothing']).toBe(true);
    expect(schemas('/api/v1/leagues/:id/contests')).not.toHaveProperty('x-changes-nothing');
    await app.close();
  });

  it('leaves a route that declares no keep without x-no-screen and with its description as written', async () => {
    const { app, schemas } = await buildApp();
    expect(schemas('/api/v1/users/:userId')).not.toHaveProperty('x-no-screen');
    expect(schemas('/api/v1/users/:userId')?.description).toBe('Read a user. Who may call: ROOT_ADMIN.');
    await app.close();
  });
});

describe('auth guard refuses to start on a route whose access it cannot enforce', () => {
  async function bootWith(declare: (app: FastifyInstance) => void): Promise<unknown> {
    const app = buildTestFastify();
    await app.register(authGuard, { jwtSecret: TEST_JWT_CREDENTIAL });
    try {
      declare(app);
      await app.ready();
      return null;
    } catch (error) {
      return error;
    } finally {
      await app.close();
    }
  }

  it('refuses a whole read declared on a write, on a route others than a root admin may call, on no model\'s table, or with no reason (#2825)', async () => {
    const whole = { table: 'users', why: 'a decision.' };
    const rootAdmin = { roles: [AccessRole.ROOT_ADMIN] } as const;
    expect(String(await bootWith((app) => { app.post('/api/v1/grid', { access: rootAdmin, readsWhole: whole }, async () => ({})); })))
      .toContain('POST /api/v1/grid declares it reads users whole, but it is not a GET');
    expect(String(await bootWith((app) => { app.get('/api/v1/grid', { ...signedIn, readsWhole: whole }, async () => ({})); })))
      .toContain('GET /api/v1/grid declares it reads users whole, but others than a root admin may call it');
    expect(String(await bootWith((app) => { app.get('/api/v1/grid', { access: rootAdmin, readsWhole: { ...whole, table: 'people' } }, async () => ({})); })))
      .toContain('declares it reads people whole, which is no model\'s table');
    expect(String(await bootWith((app) => { app.get('/api/v1/grid', { access: rootAdmin, readsWhole: { ...whole, why: ' ' } }, async () => ({})); })))
      .toContain('with no reason');
    expect(await bootWith((app) => { app.get('/api/v1/grid', { access: rootAdmin, readsWhole: whole }, async () => ({})); })).toBeNull();
  });

  it('refuses a route that declares no access, the handler-only form the type cannot reach', async () => {
    const error = await bootWith((app) => { app.get('/api/v1/leagues/:id/secrets', async () => ({})); });
    expect(String(error)).toContain('GET /api/v1/leagues/:id/secrets declares no access');
  });

  it('refuses a PUBLIC route with no reason, as JavaScript past the type could declare it', async () => {
    // Typed as a signed-in route, then turned PUBLIC at run time, as plain JavaScript could.
    const declared: { roles: [AccessRole.SIGNED_IN] } = { roles: [AccessRole.SIGNED_IN] };
    Object.assign(declared.roles, [AccessRole.PUBLIC]);
    const error = await bootWith((app) => { app.get('/api/v1/anything', { access: declared }, async () => ({})); });
    expect(String(error)).toContain('GET /api/v1/anything is PUBLIC without a reason');
  });

  it('refuses a WEBHOOK_SIGNED route with no verifier, so a delivery is never taken unchecked', async () => {
    // Typed as a signed-in route, then turned WEBHOOK_SIGNED at run time, as plain JavaScript could.
    const declared: { roles: [AccessRole.SIGNED_IN] } = { roles: [AccessRole.SIGNED_IN] };
    Object.assign(declared.roles, [AccessRole.WEBHOOK_SIGNED]);
    const error = await bootWith((app) => { app.post('/api/v1/provider-webhooks/anyone', { access: declared }, async () => ({})); });
    expect(String(error)).toContain('POST /api/v1/provider-webhooks/anyone is WEBHOOK_SIGNED without a verifier');
  });

  it('refuses a PUBLIC route whose path parameter would address something someone owns', async () => {
    const error = await bootWith((app) => {
      app.post('/api/v1/leagues/:id/logs', { access: { roles: [AccessRole.PUBLIC], reason: PublicReason.OPTIONAL_SESSION } }, async () => ({}));
    });
    expect(String(error)).toContain('POST /api/v1/leagues/:id/logs has a path parameter');
  });

  it('starts with a PUBLIC route whose path parameter is a public page\'s address', async () => {
    const error = await bootWith((app) => {
      app.get('/api/v1/event-pages/:urlSegment', { access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA } }, async () => ({}));
    });
    expect(error).toBeNull();
  });
});
