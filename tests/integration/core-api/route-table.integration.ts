/**
 * #2817 — the route table: every route in the generated API (`packages/contract/generated/openapi.json`)
 * is called against Postgres, and two rules are checked on each one that lives in a league:
 *
 * - **Another league's id is refused.** League A's commissioner calls the route with A's ids and
 *   one of league B's swapped in (each id in turn, then all of them): the route answers its typed
 *   403 or 404, never a success and never a row of B, and writes nothing.
 * - **Writes to an inactive league are refused.** League B is inactive: its commissioner's every
 *   non-GET call answers LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE and writes nothing.
 *
 * "Writes nothing" is read from every table before and after the call: its row count and newest
 * `updated_at`, or, for a table with no `updated_at`, a hash of all its rows, so an update to a
 * row there shows too.
 *
 * #2818 adds three more, on every route:
 *
 * - **No session is refused.** Every route the spec does not mark public (its `security`) answers its
 *   documented 401 AUTH_SESSION_REQUIRED to a caller with no session, and writes nothing.
 * - **Each route's roles hold (#3161).** Read from the roles the spec documents for it (`x-roles`,
 *   written by the auth guard from the route's own `access`): the caller one role short of the
 *   route's role (a member on a commissioner route, a commissioner on a root admin route, a user
 *   outside the league on a league or team route, another user on an account route) is refused with
 *   a documented 403 and writes nothing; and on every read, the caller who holds the role is let
 *   through the access check (`route-table-gates.ts`).
 * - **A malformed path id is refused before the route runs.** Each path parameter named `id` or
 *   `…Id`, set to a string that is not a UUID with the rest of the request valid, answers 400
 *   FST_ERR_VALIDATION naming that parameter, never a Prisma 500 (#2863). The caller is a root
 *   admin, whom no access gate stops before validation.
 * - **A double submit writes one send's rows.** Every create route (one that documents 201) sent
 *   twice at once writes what one send writes, succeeds once, and refuses the other with a typed
 *   4xx, never a 500 (`route-table-creates.ts` builds a fresh request for each send).
 *
 * A route added to the API is in the table automatically; `route-table-exceptions.ts` is the only
 * way out, each entry with its reason. An entry naming an open defect keeps the route in its check,
 * which must still fail, so the day the fix lands the suite says to delete the entry (#2903).
 * Background: scan findings C4, J1, C7, C8 and F1 (a route that served another league's row, or
 * wrote to an inactive league).
 */
import { isDeepStrictEqual } from 'node:util';
import type { Response } from 'light-my-request';
import { cleanupTestData, createTestUser, deliverQueuedIntegrationEmail, drainBackgroundJobs, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests, withoutJsonBodyHeaders, type TestUserResult } from '../helpers';
import { idsForPath, seedRouteTableWorld, type RouteTableLeague, type RouteTableWorld, type LeagueScopedId } from '../route-table-fixture';
import { requestFor, routeLabel, routeTable, type IdValues, type Route, type SampleValues } from '../route-table-requests';
import { ROUTE_TABLE_EXCEPTIONS, type RouteTableCheck, type RouteTableException } from '../route-table-exceptions';
import { ACCESS_REFUSALS, hasCallerOneRoleShort, heldRoleOf, holderOf, oneRoleShort, rolesOf, type RouteTableCallers } from '../route-table-gates';
import { AccessRole, REQUEST_LIMITS } from '../../../packages/core-api/src/plugins/route-access';
import { CREATE_BUILDER_OPERATIONS, CREATED_PROVIDER_LEAGUE_CODE_PREFIX, createCallFor, createdSportLeagueIds, sendCreate } from '../route-table-creates';
import { deleteTestSportLeagues } from '../../support/test-slots';
import { LEAGUE_READ_ONLY } from '../../../packages/core-api/src/modules/leagues/league-read-only';
import { isIdPathParameter } from '../../../packages/core-api/src/plugins/id-path-parameters';

// No mocks.

const ROUTES = routeTable();
const LEAGUE_ROUTES = ROUTES.filter((route) => route.scopedIds.length > 0);
/** The routes that may write: a POST declared to change nothing (`x-changes-nothing`) is a read (#3274). */
const WRITE_ROUTES = LEAGUE_ROUTES.filter((route) => route.method !== 'GET' && route.operation['x-changes-nothing'] !== true);
/**
 * Every route that needs a session: the spec's global BearerAuth. A public route's operation says
 * it needs none (`security: []`) or takes one optionally (an empty requirement among its own).
 */
const SESSION_ROUTES = ROUTES.filter(({ operation: { security } }) => security === undefined
  || (security.length > 0 && !security.some((requirement) => Object.keys(requirement).length === 0)));
/** The create routes: each documents 201 Created. */
const CREATE_ROUTES = ROUTES.filter((route) => route.documented.includes(201));

let world: RouteTableWorld;
let writeSnapshotSql: string;
let rowCountSql: string;
/** League A's callers, and a signed-in user in no league of the world. */
let callers: RouteTableCallers;

beforeAll(async () => {
  await setupIntegrationTests();
  await cleanupTestData();
  world = await seedRouteTableWorld();
  // The fixture's invitation emails and jobs land now, so no call's write snapshot catches them.
  await drainBackgroundJobs();
  await deliverQueuedIntegrationEmail();
  // Every table's row count and latest update, and for a table with no updated_at a hash of its rows,
  // so an update there shows too: a refused call leaves all of them as they were.
  const tables = await getPrisma().$queryRaw<{ table_name: string; has_updated_at: boolean }[]>`
    SELECT t.table_name, EXISTS (
      SELECT 1 FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND c.table_name = t.table_name AND c.column_name = 'updated_at'
    ) AS has_updated_at
    FROM information_schema.tables t
    WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND t.table_name <> '_prisma_migrations'
    ORDER BY t.table_name`;
  writeSnapshotSql = tables.map(({ table_name: table, has_updated_at: hasUpdatedAt }) =>
    `SELECT '${table}' AS name, count(*)::int AS rows, ${hasUpdatedAt ? 'max(updated_at)::text' : 'coalesce(sum(hashtext(row_data::text)::bigint), 0)::text'} AS updated FROM "${table}" row_data`).join(' UNION ALL ');
  rowCountSql = tables.map(({ table_name: table }) => `SELECT '${table}' AS name, count(*)::int AS rows FROM "${table}"`).join(' UNION ALL ');
  callers = { world, outsider: await createTestUser({ displayName: 'Route Table Outsider' }) };
}, 120_000);

afterAll(async () => {
  // The test data first: it takes the events made in the suite's own sport leagues, which hold their slots.
  await cleanupTestData();
  await deleteTestSportLeagues(getPrisma(), createdSportLeagueIds);
  await getPrisma().providerLeague.deleteMany({ where: { code: { startsWith: CREATED_PROVIDER_LEAGUE_CODE_PREFIX } } });
  await teardownIntegrationTests();
});

async function writeSnapshot(): Promise<Record<string, string>> {
  const rows = await getPrisma().$queryRawUnsafe<{ name: string; rows: number; updated: string | null }[]>(writeSnapshotSql);
  return Object.fromEntries(rows.map(({ name, rows: count, updated }) => [name, `${String(count)} rows, ${updated ?? '-'}`]));
}

function valuesOf(league: RouteTableLeague): SampleValues {
  const year = new Date().getUTCFullYear();
  return {
    string: (name) => (name === 'leagueCode' ? league.league.leagueCode : undefined),
    // A contest grant above every cap, so only the league's state can refuse it.
    number: (name) => (name === 'year' || name === 'championshipYear' ? year : name === 'entriesPerContest' ? 1000 : undefined),
  };
}

function call(route: Route, caller: TestUserResult, request: { url: string; payload?: unknown }): Promise<Response> {
  return getApp().inject({
    method: route.method,
    url: request.url,
    headers: request.payload === undefined ? withoutJsonBodyHeaders(caller.headers) : caller.headers,
    ...(request.payload === undefined ? {} : { payload: request.payload as object }),
  });
}

function exceptionFor(route: Route, check: RouteTableCheck, swapped?: readonly LeagueScopedId[]): RouteTableException | undefined {
  return ROUTE_TABLE_EXCEPTIONS.find((entry) => entry.operationId === route.operationId && entry.check === check
    && (entry.swapped === undefined || (swapped?.length === 1 && swapped[0] === entry.swapped)));
}

/**
 * Asserts a check's outcome for a route. With no known defect, the route answers what the check
 * expects. With one, the check still runs and must still fail: once it passes, the fix has landed and
 * the exception naming the defect must go, so a fixed route can't stay out of the table (#2903).
 */
function expectOutcome(exception: RouteTableException | undefined, outcome: unknown, expected: unknown): void {
  if (exception?.defect === undefined) {
    expect(outcome).toEqual(expected);
    return;
  }
  const fixed = isDeepStrictEqual(outcome, expected);
  expect({ defect: exception.defect, ...(fixed ? { fixed: `defect #${String(exception.defect)} is fixed: delete ${exception.operationId}'s ${exception.check} exception` } : {}) })
    .toEqual({ defect: exception.defect });
}

/** The answer a refused call gives: its status, its typed code, and nothing else in the body. */
function refusalOf(response: Response): { status: number; code: unknown; bodyKeys: string[] } {
  const body = response.json<{ error?: { code?: unknown } }>();
  return { status: response.statusCode, code: body.error?.code, bodyKeys: Object.keys(body) };
}

/** Each way of calling a route with one of league B's ids among A's: each scoped id alone, then all of them. */
function crossLeagueVariants(route: Route): { label: string; swapped: readonly LeagueScopedId[] }[] {
  const single = route.scopedIds.map((key) => ({ label: `B's ${key}`, swapped: [key] }));
  return route.scopedIds.length > 1 ? [...single, { label: 'all of B\'s ids', swapped: route.scopedIds }] : single;
}

/** The ids a contest decides: with another league's contest, a request names that contest's slot, event, field and game. */
const CONTEST_TIED_IDS = ['contestSeasonSlotId', 'seasonSlotId', 'sportEventId', 'sportEventParticipantId', 'sportEventRoundMatchId'] as const;

/** League A's ids for a route with `swapped` taken from league B, and B's contest-tied ids with B's contest, as a request copied from B would. */
function mixedIds(path: string, swapped: readonly LeagueScopedId[]): IdValues {
  const ids = idsForPath(world.a, path);
  const theirs = idsForPath(world.b, path);
  const taken = swapped.includes('contestId') ? [...swapped, ...CONTEST_TIED_IDS] : swapped;
  for (const key of taken) ids[key] = theirs[key];
  return ids;
}

const crossLeagueCases = LEAGUE_ROUTES.flatMap((route) => crossLeagueVariants(route)
  .filter((variant) => { const entry = exceptionFor(route, 'crossLeague', variant.swapped); return entry === undefined || entry.expect !== undefined || entry.defect !== undefined; })
  .map((variant) => ({ name: `${routeLabel(route)} with ${variant.label}`, route, variant })));

describe('route table: another league\'s id is refused', () => {
  test.each(crossLeagueCases)('$name is refused with its typed 403 or 404 and writes nothing', async ({ route, variant }) => {
    const before = await writeSnapshot();
    const response = await call(route, world.a.commissioner, requestFor(route, mixedIds(route.path, variant.swapped), valuesOf(world.a)));
    const after = await writeSnapshot();

    const exception = exceptionFor(route, 'crossLeague', variant.swapped);
    const expected = exception?.expect;
    const refusal = refusalOf(response);
    const wrote = !isDeepStrictEqual(after, before);
    if (expected === undefined) {
      expectOutcome(exception,
        { refused: [403, 404].includes(refusal.status), documented: route.documented.includes(refusal.status), typed: typeof refusal.code === 'string', bodyKeys: refusal.bodyKeys, wrote },
        { refused: true, documented: true, typed: true, bodyKeys: ['error'], wrote: false });
    } else if (expected.code === undefined) {
      // A read the route answers for the caller's own league: none of league B's rows in it.
      const theirs = Object.values(idsForPath(world.b, route.path)).filter((id) => response.body.includes(id));
      expect({ status: response.statusCode, theirs, wrote }).toEqual({ status: expected.status, theirs: [], wrote: false });
    } else {
      expect({ ...refusal, wrote }).toEqual({ status: expected.status, code: expected.code, bodyKeys: ['error'], wrote: false });
    }
  });
});

/** Who calls each write in the inactive league: its commissioner, and a root admin, whom no access gate stops. */
const INACTIVE_CALLERS: readonly { check: InactiveCheck; label: string; caller: () => TestUserResult }[] = [
  { check: 'inactiveWrite', label: 'its commissioner', caller: () => world.b.commissioner },
  { check: 'inactiveWriteAsRootAdmin', label: 'a root admin', caller: () => world.rootAdmin },
];
type InactiveCheck = Extract<RouteTableCheck, 'inactiveWrite' | 'inactiveWriteAsRootAdmin'>;

const inactiveWriteCases = INACTIVE_CALLERS.flatMap(({ check, label, caller }) => WRITE_ROUTES
  .filter((route) => { const entry = exceptionFor(route, check); return entry === undefined || entry.expect !== undefined || entry.defect !== undefined; })
  .map((route) => ({ name: `${routeLabel(route)} by ${label}`, route, check, caller })));

describe('route table: writes to an inactive league are refused', () => {
  test.each(inactiveWriteCases)('$name in the inactive league answers its read-only refusal and writes nothing', async ({ route, check, caller }) => {
    const before = await writeSnapshot();
    const response = await call(route, caller(), requestFor(route, idsForPath(world.b, route.path), valuesOf(world.b)));
    const after = await writeSnapshot();

    const exception = exceptionFor(route, check);
    const expected = exception?.expect ?? { status: LEAGUE_READ_ONLY.statusCode, code: LEAGUE_READ_ONLY.code };
    expectOutcome(exception, { ...refusalOf(response), wrote: !isDeepStrictEqual(after, before) }, { status: expected.status, code: expected.code, bodyKeys: ['error'], wrote: false });
  });
});

/** The request for a route with one of its path ids, at `index` among the path's parameters, replaced by a string that is not a UUID. */
function withMalformedPathId(route: Route, index: number): { url: string; payload?: unknown } {
  const request = requestFor(route, idsForPath(world.a, route.path), valuesOf(world.a));
  const queryAt = request.url.indexOf('?');
  const segments = (queryAt < 0 ? request.url : request.url.slice(0, queryAt)).split('/');
  const parameterAt = route.path.split('/').map((segment, at) => (segment.startsWith('{') ? at : -1)).filter((at) => at >= 0);
  segments[parameterAt[index]] = 'not-a-uuid';
  return { ...request, url: segments.join('/') + (queryAt < 0 ? '' : request.url.slice(queryAt)) };
}

const malformedIdCases = ROUTES.flatMap((route) => [...route.path.matchAll(/\{([^}]+)\}/g)]
  .map(([, name], index) => ({ name, index }))
  .filter(({ name }) => isIdPathParameter(name))
  .map(({ name, index }) => ({ label: `${route.method} ${route.path} (${route.operationId}) with ${name}=not-a-uuid`, route, parameter: name, index })));

describe('route table: a malformed path id is refused before the route runs', () => {
  test('the table holds every id path parameter in the API', () => {
    expect(malformedIdCases.length).toBeGreaterThanOrEqual(250);
  });

  test.each(malformedIdCases)('$label answers 400 FST_ERR_VALIDATION naming the id', async ({ route, parameter, index }) => {
    const response = await call(route, world.rootAdmin, withMalformedPathId(route, index));

    const body = response.json<{ error?: { code?: unknown; details?: readonly { instancePath?: string }[] } }>();
    expect({ status: response.statusCode, code: body.error?.code, refused: (body.error?.details ?? []).map((detail) => detail.instancePath) })
      .toEqual({ status: 400, code: 'FST_ERR_VALIDATION', refused: [`/${parameter}`] });
  });
});

describe('route table: a caller with no session is refused', () => {
  test.each(SESSION_ROUTES.map((route) => ({ name: routeLabel(route), route })))('$name answers its documented 401 AUTH_SESSION_REQUIRED and writes nothing', async ({ route }) => {
    const request = requestFor(route, idsForPath(world.a, route.path), valuesOf(world.a));
    const before = await writeSnapshot();
    const response = await getApp().inject({
      method: route.method,
      url: request.url,
      ...(request.payload === undefined ? {} : { headers: { 'content-type': 'application/json' }, payload: request.payload as object }),
    });
    const after = await writeSnapshot();

    expect({ ...refusalOf(response), documented: route.documented.includes(401) }).toEqual({ status: 401, code: 'AUTH_SESSION_REQUIRED', bodyKeys: ['error'], documented: true });
    expect(after).toEqual(before);
  });
});

/** Every route a signed-in caller can fall one role short of, with that caller and their refusal. */
const oneRoleShortCases = ROUTES.map((route) => ({ route, role: heldRoleOf(route) }))
  .filter(({ role }) => hasCallerOneRoleShort(role))
  .map(({ route, role }) => ({ name: `${routeLabel(route)} (${role})`, route, role }));

describe('route table: a caller one role short of a route\'s role is refused', () => {
  test.each(oneRoleShortCases)('$name refuses the caller one role short with its documented 403 and writes nothing', async ({ route, role }) => {
    const short = oneRoleShort(role, route, callers);
    if (short === undefined) throw new Error(`${routeLabel(route)}: no caller is one role short of ${role}`);
    const before = route.method === 'GET' ? undefined : await writeSnapshot();
    const response = await call(route, short.caller, requestFor(route, idsForPath(world.a, route.path), valuesOf(world.a)));
    const after = route.method === 'GET' ? undefined : await writeSnapshot();
    const wrote = Object.keys(after ?? {}).filter((table) => after?.[table] !== before?.[table]).map((table) => `${table}: ${before?.[table] ?? '-'} -> ${after?.[table] ?? '-'}`);
    expect({ caller: short.label, ...refusalOf(response), documented: route.documented.includes(403), wrote })
      .toEqual({ caller: short.label, status: 403, code: short.code, bodyKeys: ['error'], documented: true, wrote: [] });
  });

  it('covers the routes held to each role', () => {
    const count = (role: AccessRole) => oneRoleShortCases.filter((each) => each.role === role).length;
    expect({ commissioner: count(AccessRole.COMMISSIONER) >= 30, rootAdmin: count(AccessRole.ROOT_ADMIN) >= 100, member: count(AccessRole.LEAGUE_MEMBER) >= 30, account: count(AccessRole.ACCOUNT_OWNER) >= 10 })
      .toEqual({ commissioner: true, rootAdmin: true, member: true, account: true });
  });
});

/**
 * Every read whose role a caller here holds. Only reads: a write let through would change the
 * world every other case reads; the refusals above and the suites of each module cover writes. Each
 * read is also held to the unit of work: a write it makes answers WRITE_OUTSIDE_UNIT_OF_WORK (#3005).
 */
const holderCases = ROUTES.filter((route) => route.method === 'GET' && heldRoleOf(route) !== AccessRole.WEBHOOK_SIGNED)
  .map((route) => ({ name: `${routeLabel(route)} (${rolesOf(route).join(', ')})`, route }));

describe('route table: a caller who holds a read\'s role passes its access check', () => {
  test.each(holderCases)('$name lets the role\'s holder past the access check, and writes nothing outside a unit of work', async ({ route }) => {
    const holder = holderOf(heldRoleOf(route), callers);
    const request = requestFor(route, idsForPath(world.a, route.path), valuesOf(world.a));
    const response = holder === null || holder === undefined
      ? await getApp().inject({ method: route.method, url: request.url })
      : await call(route, holder, request);
    const { status, code } = refusalOf(response);
    // A read runs with no unit of work open, so a write it makes is refused (#3005): whatever else
    // the read answers, it never answers that refusal.
    expect(code).not.toBe('WRITE_OUTSIDE_UNIT_OF_WORK');
    const exception = exceptionFor(route, 'holder');
    if (exception?.expect !== undefined) {
      expect({ status, code }).toEqual(exception.expect);
      return;
    }
    expect({ status, refusedByAccess: typeof code === 'string' && ACCESS_REFUSALS.has(code) }).toEqual({ status, refusedByAccess: false });
  });
});

async function rowCounts(): Promise<Record<string, number>> {
  const rows = await getPrisma().$queryRawUnsafe<{ name: string; rows: number }[]>(rowCountSql);
  return Object.fromEntries(rows.map(({ name, rows: count }) => [name, count]));
}

/** The rows each table gained or lost while `send` ran, with every job and email it queued done. */
async function rowsWrittenBy(send: () => Promise<Response[]>): Promise<{ responses: Response[]; written: Record<string, number> }> {
  const before = await rowCounts();
  const responses = await send();
  await drainBackgroundJobs();
  await deliverQueuedIntegrationEmail();
  const after = await rowCounts();
  const written = Object.fromEntries(Object.entries(after).filter(([table, count]) => count !== before[table]).map(([table, count]) => [table, count - (before[table] ?? 0)]));
  return { responses, written };
}

const doubleSubmitCases = CREATE_ROUTES
  .filter((route) => { const entry = exceptionFor(route, 'doubleSubmit'); return entry === undefined || entry.defect !== undefined; })
  .map((route) => ({ name: routeLabel(route), route }));

describe('route table: a create sent twice at once writes what one send writes', () => {
  test.each(doubleSubmitCases)('$name sent twice at once writes what one send writes, succeeds at least once, and refuses any other with a typed documented 4xx, never a 500', async ({ route }) => {
    const context = { world, route, defaultCaller: heldRoleOf(route) === AccessRole.ROOT_ADMIN ? world.rootAdmin : world.a.commissioner, values: valuesOf(world.a) };
    const once = await createCallFor(context);
    const single = await rowsWrittenBy(async () => [await sendCreate(route, once)]);
    const twice = await createCallFor(context);
    const double = await rowsWrittenBy(() => Promise.all([sendCreate(route, twice), sendCreate(route, twice)]));

    expect(single.responses.map((response) => response.statusCode)).toEqual([201]);
    // Every answer of the two is a 201 or a typed, documented 4xx with only its error in the body.
    const untyped = double.responses.filter((response) => response.statusCode !== 201).map(refusalOf).filter((refusal) => !(refusal.status < 500
      && route.documented.includes(refusal.status) && typeof refusal.code === 'string' && isDeepStrictEqual(refusal.bodyKeys, ['error'])));
    expectOutcome(exceptionFor(route, 'doubleSubmit'),
      { succeeded: double.responses.some((response) => response.statusCode === 201), untyped, written: double.written },
      { succeeded: true, untyped: [], written: single.written });
  });
});

/**
 * A route counts per user exactly when it needs a session (#3227). Both the limiter and the guard
 * ask `admitsWithoutSession`, and the guard writes its answer as the route's `security`, so the
 * test reads that answer (`SESSION_ROUTES`) rather than keeping its own list of sessionless roles.
 */
describe('route table: every route has a request limit no looser than its role\'s', () => {
  test.each(ROUTES.map((route) => ({ name: routeLabel(route), route })))('$name documents its 429 and a limit no looser than its roles\' own, counted per user or per address as its roles need', ({ route }) => {
    const roles = rolesOf(route);
    const ceiling = Math.min(...roles.map((role) => REQUEST_LIMITS[role].perMinute));
    const limit = route.operation['x-rate-limit'];
    expect({ documents429: route.documented.includes(429), withinRole: limit.perMinute <= ceiling, per: limit.per })
      .toEqual({ documents429: true, withinRole: true, per: SESSION_ROUTES.includes(route) ? 'user' : 'address' });
  });
});

describe('route table: the exceptions list', () => {
  test('names only routes in the API, each for a check the route runs, once, with a reason', () => {
    const stale = ROUTE_TABLE_EXCEPTIONS.filter((entry) => {
      const route = ROUTES.find((each) => each.operationId === entry.operationId);
      if (route === undefined || (entry.swapped !== undefined && !route.scopedIds.includes(entry.swapped))) return true;
      const checked = entry.check === 'crossLeague' ? LEAGUE_ROUTES : entry.check === 'doubleSubmit' ? CREATE_ROUTES : entry.check === 'holder' ? holderCases.map((each) => each.route) : WRITE_ROUTES;
      return !checked.includes(route);
    });
    const keys = ROUTE_TABLE_EXCEPTIONS.map((entry) => `${entry.operationId} ${entry.check}`);
    expect({
      stale,
      duplicates: keys.filter((key, index) => keys.indexOf(key) !== index),
      unexplained: ROUTE_TABLE_EXCEPTIONS.filter((entry) => entry.reason.trim() === ''),
      // A known defect is still checked and must still fail; an expected answer would be asserted instead.
      defectWithAnswer: ROUTE_TABLE_EXCEPTIONS.filter((entry) => entry.defect !== undefined && entry.expect !== undefined),
    }).toEqual({ stale: [], duplicates: [], unexplained: [], defectWithAnswer: [] });
  });

  test('names a request builder only for a create route in the API', () => {
    expect(CREATE_BUILDER_OPERATIONS.filter((operationId) => !CREATE_ROUTES.some((route) => route.operationId === operationId))).toEqual([]);
  });

  test('the table holds every league route in the API', () => {
    expect(LEAGUE_ROUTES.length).toBeGreaterThanOrEqual(90);
  });
});
