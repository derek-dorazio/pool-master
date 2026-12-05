/**
 * Every root admin route is rate limited per address, through the one limiter (#1834, #1858).
 * Each operation of the committed OpenAPI document (which `api:check` keeps in step with the
 * routes) is asked first by a signed-in member: one that answers 403
 * ROOT_ADMIN_ACCESS_REQUIRED is a root admin route, and a root admin's request to it must carry
 * the limiter's headers and document the 429. A route nobody remembered to limit fails here.
 */
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ErrorEnvelopeSchema } from '@poolmaster/shared/dto';
import { createTestUser, getApp, setupIntegrationTests, teardownIntegrationTests, withoutJsonBodyHeaders } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/**
 * Routes any signed-in user may call, whose handler refuses a member only some of what they ask
 * with the same code: a member lists the events still open for contests, a root admin any.
 */
const MEMBER_ROUTES: ReadonlySet<string> = new Set(['GET /api/v1/events/']);

interface Operation {
  method: HttpMethod;
  path: string;
  documents429: boolean;
}

interface OpenApiSpec {
  paths: Record<string, Partial<Record<Lowercase<HttpMethod>, { responses?: Record<string, unknown> }>>>;
}

function operationsOf(spec: OpenApiSpec): Operation[] {
  return Object.entries(spec.paths).flatMap(([path, item]) => METHODS.flatMap((method) => {
    const operation = item[method.toLowerCase() as Lowercase<HttpMethod>];
    return operation === undefined ? [] : [{ method, path, documents429: operation.responses?.['429'] !== undefined }];
  }));
}

/** Every path parameter a random id: the guard and the limiter answer before anything reads it. */
function urlOf(path: string): string {
  return path.replace(/\{[^}]+\}/g, () => randomUUID());
}

/**
 * A write carries a body of a type no route parses, so it ends in 415 after the request hooks
 * (the guard and the limiter) and before any handler runs; a read runs as it is.
 */
function requestOf(operation: Operation, headers: Record<string, string>, remoteAddress: string) {
  const write = operation.method !== 'GET';
  return getApp().inject({
    method: operation.method,
    url: urlOf(operation.path),
    headers: write ? { ...withoutJsonBodyHeaders(headers), 'content-type': 'application/x-not-parsed' } : headers,
    ...(write ? { payload: 'x' } : {}),
    remoteAddress,
  });
}

describe('Root admin rate limit', () => {
  it('limits every operation that refuses a member as root admin only, and documents its 429', async () => {
    const member = await createTestUser();
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const operations = operationsOf(JSON.parse(readFileSync(join(__dirname, '../../../packages/shared/generated/openapi.json'), 'utf8')) as OpenApiSpec);

    const unlimited: string[] = [];
    let rootAdminRoutes = 0;
    for (const operation of operations) {
      const asMember = await requestOf(operation, member.headers, '10.9.0.1');
      if (MEMBER_ROUTES.has(`${operation.method} ${operation.path}`)) continue;
      if (asMember.statusCode !== 403 || ErrorEnvelopeSchema.parse(asMember.json()).error.code !== 'ROOT_ADMIN_ACCESS_REQUIRED') continue;
      rootAdminRoutes += 1;
      const asRootAdmin = await requestOf(operation, rootAdmin.headers, '10.9.0.2');
      if (asRootAdmin.headers['x-ratelimit-limit'] === undefined || !operation.documents429) {
        unlimited.push(`${operation.method} ${operation.path}`);
      }
    }

    expect(unlimited).toEqual([]);
    // The walk found the admin routes at all: a broken member request would find none and pass.
    expect(rootAdminRoutes).toBeGreaterThan(50);
  });

  it('limits a user route only a root admin may call, then answers 429 ROOT_ADMIN_RATE_LIMITED for that address only', async () => {
    const app = getApp();
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    // An unknown user answers 404, which still counts toward the limit.
    const reset = (remoteAddress: string) => app.inject({
      method: 'POST', url: `/api/v1/users/${randomUUID()}/reset-password`, headers: withoutJsonBodyHeaders(rootAdmin.headers), remoteAddress,
    });

    // The limit as the route states it; the walk above checks every route states one.
    const first = await reset('10.9.1.1');
    expect(first.statusCode).toBe(404);
    const limit = Number(first.headers['x-ratelimit-limit']);
    expect(limit).toBeGreaterThan(0);
    for (let index = 1; index < limit; index += 1) {
      const res = await reset('10.9.1.1');
      expect(res.statusCode).toBe(404);
    }

    const over = await reset('10.9.1.1');
    expect(over.statusCode).toBe(429);
    expect(ErrorEnvelopeSchema.parse(over.json())).toMatchObject({ error: { code: 'ROOT_ADMIN_RATE_LIMITED' } });

    const otherAddress = await reset('10.9.1.2');
    expect(otherAddress.statusCode).toBe(404);
  });
});
