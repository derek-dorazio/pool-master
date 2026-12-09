/**
 * #2817 — the route table: every route in the generated API (`packages/shared/generated/openapi.json`)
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
 * A route added to the API is in the table automatically; `route-table-exceptions.ts` is the only
 * way out, each entry with its reason. Background: scan findings C4, J1, C7, C8 and F1 (a route
 * that served another league's row, or wrote to an inactive league).
 */
import type { Response } from 'light-my-request';
import { cleanupTestData, deliverQueuedIntegrationEmail, drainBackgroundJobs, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests, withoutJsonBodyHeaders, type TestUserResult } from '../helpers';
import { idsForPath, seedRouteTableWorld, type RouteTableLeague, type RouteTableWorld, type LeagueScopedId } from '../route-table-fixture';
import { requestFor, routeTable, type IdValues, type Route, type SampleValues } from '../route-table-requests';
import { ROUTE_TABLE_EXCEPTIONS, type RouteTableCheck, type RouteTableException } from '../route-table-exceptions';
import { LEAGUE_READ_ONLY } from '../../../packages/core-api/src/modules/leagues/league-read-only';

// No mocks.

const ROUTES = routeTable();
const LEAGUE_ROUTES = ROUTES.filter((route) => route.scopedIds.length > 0);
const WRITE_ROUTES = LEAGUE_ROUTES.filter((route) => route.method !== 'GET');

let world: RouteTableWorld;
let writeSnapshotSql: string;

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
}, 120_000);

afterAll(async () => {
  await cleanupTestData();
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
  .filter((variant) => { const entry = exceptionFor(route, 'crossLeague', variant.swapped); return entry === undefined || entry.expect !== undefined; })
  .map((variant) => ({ name: `${route.method} ${route.path} (${route.operationId}) with ${variant.label}`, route, variant })));

describe('route table: another league\'s id is refused', () => {
  test.each(crossLeagueCases)('$name is refused with its typed 403 or 404 and writes nothing', async ({ route, variant }) => {
    const before = await writeSnapshot();
    const response = await call(route, world.a.commissioner, requestFor(route, mixedIds(route.path, variant.swapped), valuesOf(world.a)));
    const after = await writeSnapshot();

    const expected = exceptionFor(route, 'crossLeague', variant.swapped)?.expect;
    const refusal = refusalOf(response);
    if (expected === undefined) {
      expect({ ...refusal, refused: [403, 404].includes(refusal.status), documented: route.documented.includes(refusal.status) }).toMatchObject({
        refused: true,
        documented: true,
        code: expect.any(String) as string,
        bodyKeys: ['error'],
      });
    } else if (expected.code === undefined) {
      // A read the route answers for the caller's own league: none of league B's rows in it.
      const theirs = Object.values(idsForPath(world.b, route.path)).filter((id) => response.body.includes(id));
      expect({ status: response.statusCode, theirs }).toEqual({ status: expected.status, theirs: [] });
    } else {
      expect(refusal).toEqual({ status: expected.status, code: expected.code, bodyKeys: ['error'] });
    }
    expect(after).toEqual(before);
  });
});

/** Who calls each write in the inactive league: its commissioner, and a root admin, whom no access gate stops. */
const INACTIVE_CALLERS: readonly { check: InactiveCheck; label: string; caller: () => TestUserResult }[] = [
  { check: 'inactiveWrite', label: 'its commissioner', caller: () => world.b.commissioner },
  { check: 'inactiveWriteAsRootAdmin', label: 'a root admin', caller: () => world.rootAdmin },
];
type InactiveCheck = Extract<RouteTableCheck, 'inactiveWrite' | 'inactiveWriteAsRootAdmin'>;

const inactiveWriteCases = INACTIVE_CALLERS.flatMap(({ check, label, caller }) => WRITE_ROUTES
  .filter((route) => exceptionFor(route, check)?.expect !== undefined || exceptionFor(route, check) === undefined)
  .map((route) => ({ name: `${route.method} ${route.path} (${route.operationId}) by ${label}`, route, check, caller })));

describe('route table: writes to an inactive league are refused', () => {
  test.each(inactiveWriteCases)('$name in the inactive league answers its read-only refusal and writes nothing', async ({ route, check, caller }) => {
    const before = await writeSnapshot();
    const response = await call(route, caller(), requestFor(route, idsForPath(world.b, route.path), valuesOf(world.b)));
    const after = await writeSnapshot();

    const expected = exceptionFor(route, check)?.expect ?? { status: LEAGUE_READ_ONLY.statusCode, code: LEAGUE_READ_ONLY.code };
    expect(refusalOf(response)).toEqual({ status: expected.status, code: expected.code, bodyKeys: ['error'] });
    expect(after).toEqual(before);
  });
});

describe('route table: the exceptions list', () => {
  test('names only routes in the API, each for a check the route runs, once, with a reason', () => {
    const stale = ROUTE_TABLE_EXCEPTIONS.filter((entry) => {
      const route = ROUTES.find((each) => each.operationId === entry.operationId);
      if (route === undefined || (entry.swapped !== undefined && !route.scopedIds.includes(entry.swapped))) return true;
      return !(entry.check === 'crossLeague' ? LEAGUE_ROUTES : WRITE_ROUTES).includes(route);
    });
    const keys = ROUTE_TABLE_EXCEPTIONS.map((entry) => `${entry.operationId} ${entry.check}`);
    expect({ stale, duplicates: keys.filter((key, index) => keys.indexOf(key) !== index), unexplained: ROUTE_TABLE_EXCEPTIONS.filter((entry) => entry.reason.trim() === '') })
      .toEqual({ stale: [], duplicates: [], unexplained: [] });
  });

  test('the table holds every league route in the API', () => {
    expect(LEAGUE_ROUTES.length).toBeGreaterThanOrEqual(90);
  });
});
