/**
 * #1243 — the missing-index check itself: it reports an app query that reads a growing table whole
 * because no index serves its filter, passes it once an index does, and plans only what the app's
 * client sends.
 *
 * The live probes plan on the check's plan database (`index-plan-database.ts`), as the check does.
 * They filter `users.timezone`, which no index has, and `league_memberships.joined_at`, which only
 * an index leading on `status` holds; the probe index is dropped after. Whether another index could
 * serve a read the planner walked is also tested on fixed plans, which state the plan outright.
 */
import type { Prisma } from '@prisma/client';
import { BOUNDED_TABLES } from '../bounded-tables';
import { cleanupTestData, createTestUser, getApp, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import {
  describeScanFailures,
  describeUnindexedScans,
  findUnindexedScans,
  planUnindexedScans,
  findWholeScans,
  indexCheck,
  planWholeScans,
  readIndexLeads,
  stopsEarly,
  type IndexLead,
  type PlanNode,
  type Statement,
} from '../index-check';
import { getPlanPrisma } from '../index-plan-database';
import { CUSTOMER_USERS_READ_WHOLE } from '../../../packages/core-api/src/modules/customers/customer-reads-whole';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const BY_TIMEZONE = 'SELECT "public"."users"."id" FROM "public"."users" WHERE "public"."users"."timezone" = $1';
const BY_TIMEZONE_IN_ID_ORDER = `${BY_TIMEZONE} ORDER BY "public"."users"."id"`;
const BY_EMAIL = 'SELECT "public"."users"."id" FROM "public"."users" WHERE "public"."users"."email" = $1';
const MEMBERSHIPS_BY_JOINED_AT = 'SELECT "public"."league_memberships"."id" FROM "public"."league_memberships" WHERE "public"."league_memberships"."joined_at" = $1';
const MEMBERSHIPS_BY_LEAGUE = 'SELECT "public"."league_memberships"."id" FROM "public"."league_memberships" WHERE "public"."league_memberships"."league_id" = $1';
const LEAGUES_BY_CODE_PATTERN_IN_ORDER = 'SELECT "public"."leagues"."id" FROM "public"."leagues" WHERE "public"."leagues"."league_code"::text ILIKE $1 ORDER BY "public"."leagues"."id"';
const MEMBERSHIPS_JOINED_WITH_USER = 'SELECT "m"."id" FROM "public"."users" AS "u" JOIN "public"."league_memberships" AS "m" ON "m"."joined_at" = "u"."created_at" WHERE "u"."id" = $1';
// As Prisma sends `user.findMany({ orderBy: { id: 'asc' } })` and `user.count()`: an OFFSET, and no LIMIT.
const USERS_IN_ID_ORDER = 'SELECT "public"."users"."id" FROM "public"."users" WHERE 1=1 ORDER BY "public"."users"."id" ASC OFFSET $1';
const USERS_COUNTED = 'SELECT COUNT(*) FROM (SELECT "public"."users"."id" FROM "public"."users" WHERE 1=1 OFFSET $1) AS "sub"';
const FIRST_USER_IN_ID_ORDER = 'SELECT "public"."users"."id" FROM "public"."users" WHERE 1=1 ORDER BY "public"."users"."id" ASC LIMIT $1 OFFSET $2';
const SPORTS_BY_CREATION = 'SELECT "public"."sports"."id" FROM "public"."sports" WHERE "public"."sports"."created_at" = $1';

function sent(sql: string): Statement {
  return { sql, test: 'a probe' };
}

function queryEvent(query: string): Prisma.QueryEvent {
  return { timestamp: new Date(), query, params: '[]', duration: 0, target: 'quaint::connector::metrics' };
}

describe('missing-index check', () => {
  it('reports a read of a growing table filtered by a column no index has, as a sequential scan naming the table and the test', async () => {
    const findings = await findUnindexedScans([sent(BY_TIMEZONE)]);
    expect(findings).toEqual([{ table: 'users', how: 'a sequential scan', sql: BY_TIMEZONE, test: 'a probe' }]);
  });

  it('reports a filter on a column an index holds but does not lead on, which walks the whole index', async () => {
    const findings = await findUnindexedScans([sent(MEMBERSHIPS_BY_JOINED_AT)]);
    expect(findings).toEqual([{
      table: 'league_memberships',
      how: 'walking all of league_memberships_status_joined_at_idx, which leads on status',
      sql: MEMBERSHIPS_BY_JOINED_AT,
      test: 'a probe',
    }]);
  });

  it('reports an unindexed filter in the order of another index, which walks that index and filters every row', async () => {
    const findings = await findUnindexedScans([sent(BY_TIMEZONE_IN_ID_ORDER)]);
    expect(findings.map((finding) => finding.how)).toEqual(['walking every entry of users_pkey and filtering']);
  });

  it('passes the unindexed reads once an index leads on their filter, and reads by an indexed column', async () => {
    await getPlanPrisma().$executeRawUnsafe('CREATE INDEX index_check_probe ON users (timezone)');
    try {
      expect(await findUnindexedScans([sent(BY_TIMEZONE), sent(BY_TIMEZONE_IN_ID_ORDER), sent(BY_EMAIL), sent(MEMBERSHIPS_BY_LEAGUE)])).toEqual([]);
    } finally {
      await getPlanPrisma().$executeRawUnsafe('DROP INDEX index_check_probe');
    }
  });

  it('reports an ILIKE filter read in key order, which a plain index on the column cannot serve', async () => {
    const findings = await findUnindexedScans([sent(LEAGUES_BY_CODE_PATTERN_IN_ORDER)]);
    expect(findings.map((finding) => [finding.table, finding.how])).toEqual([['leagues', 'walking every entry of leagues_pkey and filtering']]);
  });

  it('reports a join on a column no index of the joined table leads on', async () => {
    const indexes = await readIndexLeads(getPlanPrisma());
    const scans = await planWholeScans(getPlanPrisma(), MEMBERSHIPS_JOINED_WITH_USER, indexes);
    expect(scans.map((scan) => scan.table)).toEqual(['league_memberships']);
  });

  it('plans a statement whose plan nests deeper than the Prisma engine can deserialise as a JSON column, such as a long join chain', async () => {
    const indexes = await readIndexLeads(getPlanPrisma());
    const joins = Array.from({ length: 80 }, (_, i) => `JOIN "sports" s${i + 1} ON s${i + 1}."id" = s${i}."id"`).join(' ');
    const scans = await planWholeScans(getPlanPrisma(), `SELECT s0."id" FROM "sports" s0 ${joins} WHERE s0."id" = $1`, indexes);
    expect(scans.every((scan) => scan.table === 'sports')).toBe(true);
  });

  it('does not report a whole read of a table its model declares bounded, which stays a handful of rows', async () => {
    const indexes = await readIndexLeads(getPlanPrisma());
    expect(await planWholeScans(getPlanPrisma(), SPORTS_BY_CREATION, indexes)).toEqual([{ table: 'sports', how: 'a sequential scan' }]);
    expect(await findUnindexedScans([sent(SPORTS_BY_CREATION)])).toEqual([]);
  });

  it('reads as bounded only tables the database has, each from its model\'s Bounded line, so a renamed model keeps its bound', async () => {
    const tables = await getPrisma().$queryRaw<Array<{ relname: string }>>`
      SELECT pg_class.relname FROM pg_class JOIN pg_namespace ON pg_namespace.oid = pg_class.relnamespace
      WHERE pg_namespace.nspname = 'public' AND pg_class.relkind = 'r'`;
    const names = new Set(tables.map((table) => table.relname));
    expect([...BOUNDED_TABLES].filter((table) => !names.has(table))).toEqual([]);
    expect(BOUNDED_TABLES.has('sports')).toBe(true);
    expect(BOUNDED_TABLES.has('users')).toBe(false);
  });

  it('excuses a whole read only of the table a declaring route open at every sending names, and marks that route met', async () => {
    const declared = { ...sent(BY_TIMEZONE), readsWholeOf: new Set(['users']), declaredBy: new Map([['GET /api/v1/probe', 'users']]) };
    expect(await planUnindexedScans([declared])).toEqual({ findings: [], declarationsMet: new Set(['GET /api/v1/probe']) });
    const otherTable = { ...sent(BY_TIMEZONE), readsWholeOf: new Set(['leagues']), declaredBy: new Map([['GET /api/v1/probe', 'leagues']]) };
    const { findings, declarationsMet } = await planUnindexedScans([otherTable]);
    expect(findings).toHaveLength(1);
    expect(declarationsMet.size).toBe(0);
  });

  it("excuses the Customers grid's whole read of users while its request is open, and reports the same read sent outside it", async () => {
    expect(await describeUnindexedScans()).toBeNull();
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const response = await getApp().inject({ method: 'GET', url: '/api/v1/customers/users', headers: rootAdmin.headers });
    expect(response.statusCode).toBe(200);
    expect(await describeUnindexedScans()).toBeNull();

    await getApp().inject({ method: 'GET', url: '/api/v1/customers/users', headers: rootAdmin.headers });
    // The grid's own read, sent once more by the app's client with no request of the route open.
    await getAppPrisma().user.findMany({ orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }] });
    expect(await describeUnindexedScans()).toMatch(/- users, read by/);
  });

  it("excuses a repository test's whole read run under the route's own declaration, and reports the declaration when the read inside it reads nothing whole", async () => {
    expect(await describeUnindexedScans()).toBeNull();
    await indexCheck.readingWholeAs(CUSTOMER_USERS_READ_WHOLE, () => getAppPrisma().user.findMany({ orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }] }));
    expect(await describeUnindexedScans()).toBeNull();

    const someone = await createTestUser();
    await indexCheck.readingWholeAs(CUSTOMER_USERS_READ_WHOLE, () => getAppPrisma().user.findUnique({ where: { id: someone.user.id } }));
    expect(await describeUnindexedScans()).toMatch(/1 routes declare a whole read[^\n]*\n- repository test "[^"]+" declares it reads users whole/);
  });

  it('reports a declaring route whose statements read its table whole in none, so a declaration cannot outlive its read', () => {
    expect(describeScanFailures([], [['GET /api/v1/customers/users', 'users']])).toMatch(/1 routes declare a whole read[^\n]*\n- GET \/api\/v1\/customers\/users declares it reads users whole/);
    expect(describeScanFailures([], [])).toBeNull();
  });

  it("plans the reads the app's client reports and not the tests' own reads or any insert", async () => {
    // This file's earlier app statements are planned here rather than at teardown.
    expect(await describeUnindexedScans()).toBeNull();
    await getPrisma().user.findFirst({ where: { timezone: 'Etc/UTC' }, select: { id: true } });
    expect(await describeUnindexedScans()).toBeNull();

    indexCheck.receive(queryEvent('INSERT INTO "public"."users" ("timezone") VALUES ($1)'));
    indexCheck.receive(queryEvent(BY_TIMEZONE));
    const failure = await describeUnindexedScans();
    expect(failure).toContain('1 queries read a growing table whole, with no index for their filter');
    expect(failure).toContain(`- users, read by a sequential scan, sent in "missing-index check plans the reads the app's client reports`);
    expect(await describeUnindexedScans()).toBeNull();
  });
});

/** The indexes the fixed plans below use, as `readIndexLeads` returns them. */
const INDEXES = new Map<string, IndexLead>([
  ['leagues_pkey', { table: 'leagues', column: 'id', operatorClass: 'uuid_ops' }],
  ['leagues_league_code_key', { table: 'leagues', column: 'league_code', operatorClass: 'text_ops' }],
  ['users_pkey', { table: 'users', column: 'id', operatorClass: 'uuid_ops' }],
  ['users_email_key', { table: 'users', column: 'email', operatorClass: 'text_ops' }],
  ['users_email_trgm_idx', { table: 'users', column: 'email', operatorClass: 'gin_trgm_ops' }],
  ['users_is_root_admin_is_active_idx', { table: 'users', column: 'is_root_admin', operatorClass: 'bool_ops' }],
  ['users_username_trgm_idx', { table: 'users', column: 'username', operatorClass: 'gin_trgm_ops' }],
  ['contest_entries_id_contest_id_key', { table: 'contest_entries', column: 'id', operatorClass: 'uuid_ops' }],
  ['contest_entries_contest_id_squad_id_entry_number_key', { table: 'contest_entries', column: 'contest_id', operatorClass: 'uuid_ops' }],
  ['league_memberships_user_id_status_idx', { table: 'league_memberships', column: 'user_id', operatorClass: 'uuid_ops' }],
  ['sport_event_participant_standings_sport_event_participant_i_key', { table: 'sport_event_participant_standings', column: 'sport_event_participant_id', operatorClass: 'uuid_ops' }],
  ['sport_event_participants_pkey', { table: 'sport_event_participants', column: 'id', operatorClass: 'uuid_ops' }],
  ['sport_event_participants_sport_event_id_participant_id_key', { table: 'sport_event_participants', column: 'sport_event_id', operatorClass: 'uuid_ops' }],
]);

function indexScan(index: string, alias: string, conditions: Pick<PlanNode, 'Index Cond' | 'Filter'>): PlanNode {
  return { 'Node Type': 'Index Scan', 'Index Name': index, 'Relation Name': INDEXES.get(index)?.table, Alias: alias, ...conditions };
}

const EVERY_USER_ROW = [{ table: 'users', how: 'walking every entry of users_pkey, with no filter' }];

function nestedLoop(outer: PlanNode, inner: PlanNode, joinFilter?: string): PlanNode {
  return { 'Node Type': 'Nested Loop', ...(joinFilter === undefined ? {} : { 'Join Filter': joinFilter }), Plans: [outer, inner] };
}

describe('missing-index check on what Prisma sends with no filter', () => {
  it('reports an unfiltered findMany and count, whose OFFSET plans as a Limit that stops nothing, and passes a findFirst whose LIMIT stops the walk', async () => {
    const findings = await findUnindexedScans([sent(USERS_IN_ID_ORDER), sent(USERS_COUNTED), sent(FIRST_USER_IN_ID_ORDER)]);
    expect(findings.map((finding) => [finding.sql, finding.table])).toEqual([[USERS_IN_ID_ORDER, 'users'], [USERS_COUNTED, 'users']]);
  });
});

describe('missing-index check on fixed plans: whether another index could serve a walked read', () => {
  it('passes a walk in key order filtered by a column another index leads on, and a walk by that column held second', () => {
    expect(findWholeScans(indexScan('contest_entries_id_contest_id_key', 'contest_entries', { Filter: '(contest_id = $1)' }), INDEXES)).toEqual([]);
    expect(findWholeScans(indexScan('contest_entries_id_contest_id_key', 'contest_entries', { 'Index Cond': '(contest_id = ANY ($1))' }), INDEXES)).toEqual([]);
  });

  it('reports the same walk when the filter is an ILIKE or a function of the column, which a plain index cannot serve', () => {
    expect(findWholeScans(indexScan('leagues_pkey', 'leagues', { Filter: '((league_code)::text ~~* $1)' }), INDEXES))
      .toEqual([{ table: 'leagues', how: 'walking every entry of leagues_pkey and filtering' }]);
    expect(findWholeScans(indexScan('users_pkey', 'users', { Filter: '(lower(email) = $1)' }), INDEXES))
      .toEqual([{ table: 'users', how: 'walking every entry of users_pkey and filtering' }]);
  });

  it('passes an ILIKE filter on a column a trigram index leads on', () => {
    expect(findWholeScans(indexScan('users_pkey', 'users', { Filter: '((email)::text ~~* $1)' }), INDEXES)).toEqual([]);
  });

  it("reads a bitmap index walk's filter from the heap scan above it: passed when it is served, reported when not", () => {
    const bitmapWalk = (filter: string): PlanNode => ({
      'Node Type': 'Bitmap Heap Scan',
      'Relation Name': 'users',
      Alias: 'users',
      'Recheck Cond': '(is_active = $2)',
      Filter: filter,
      Plans: [{ 'Node Type': 'Bitmap Index Scan', 'Index Name': 'users_is_root_admin_is_active_idx', 'Index Cond': '(is_active = $2)' }],
    });
    expect(findWholeScans(bitmapWalk('((email ~~* $1) OR ((username)::text ~~* $3))'), INDEXES)).toEqual([]);
    expect(findWholeScans(bitmapWalk('((timezone)::text = $1)'), INDEXES))
      .toEqual([{ table: 'users', how: 'walking all of users_is_root_admin_is_active_idx, which leads on is_root_admin' }]);
  });

  it('passes a walked side of a join looked up by its indexed join key from a side a bound value could enter by index', () => {
    const lookedUp = nestedLoop(
      indexScan('sport_event_participant_standings_sport_event_participant_i_key', 's', { Filter: '(status = $2)' }),
      indexScan('sport_event_participants_pkey', 'p', { 'Index Cond': '(id = s.sport_event_participant_id)', Filter: '(sport_event_id = $1)' }),
    );
    const joinFiltered = nestedLoop(
      indexScan('sport_event_participant_standings_sport_event_participant_i_key', 's', { Filter: '(status = $2)' }),
      indexScan('sport_event_participants_pkey', 'p', { Filter: '(sport_event_id = $1)' }),
      '(s.sport_event_participant_id = p.id)',
    );
    expect(findWholeScans(lookedUp, INDEXES)).toEqual([]);
    expect(findWholeScans(joinFiltered, INDEXES)).toEqual([]);
  });

  it('reports the walked side of a join when no side is filtered by a bound value an index could look up', () => {
    const plan = nestedLoop(
      indexScan('users_pkey', 'u', { Filter: '((timezone)::text = $1)' }),
      indexScan('league_memberships_user_id_status_idx', 'm', { 'Index Cond': '(user_id = u.id)' }),
    );
    expect(findWholeScans(plan, INDEXES)).toEqual([{ table: 'users', how: 'walking every entry of users_pkey and filtering' }]);
  });

  it('reports an index walk with no condition or filter, which reads every row, and passes it under the Limit of a LIMIT that stops it early', () => {
    const walk: PlanNode = { 'Node Type': 'Index Only Scan', 'Index Name': 'users_pkey', 'Relation Name': 'users', Alias: 'users' };
    expect(findWholeScans(walk, INDEXES)).toEqual(EVERY_USER_ROW);
    expect(findWholeScans({ 'Node Type': 'Limit', Plans: [walk] }, INDEXES, { sql: FIRST_USER_IN_ID_ORDER })).toEqual([]);
  });

  it('reports a walk under the Limit of an OFFSET alone, as Prisma ends every findMany and count, since an OFFSET stops nothing', () => {
    const walk: PlanNode = { 'Node Type': 'Index Only Scan', 'Index Name': 'users_pkey', 'Relation Name': 'users', Alias: 'users' };
    expect(findWholeScans({ 'Node Type': 'Limit', Plans: [walk] }, INDEXES)).toEqual(EVERY_USER_ROW);
    expect(findWholeScans({ 'Node Type': 'Aggregate', Plans: [{ 'Node Type': 'Limit', Plans: [walk] }] }, INDEXES)).toEqual(EVERY_USER_ROW);
  });

  it('reports a walk under a Limit when the statement also has an OFFSET with no LIMIT, since the plan does not say which clause each Limit is, and ignores LIMIT inside a quoted name or a string', () => {
    const walk: PlanNode = { 'Node Type': 'Index Only Scan', 'Index Name': 'users_pkey', 'Relation Name': 'users', Alias: 'users' };
    const offsetOverLimited = 'SELECT "sub"."id" FROM (SELECT "public"."users"."id" FROM "public"."users" LIMIT $1) AS "sub" ORDER BY "sub"."id" OFFSET $2';
    expect(findWholeScans({ 'Node Type': 'Limit', Plans: [{ 'Node Type': 'Limit', Plans: [walk] }] }, INDEXES, { sql: offsetOverLimited })).toEqual(EVERY_USER_ROW);
    expect(stopsEarly(offsetOverLimited, 2)).toBe(false);
    expect(stopsEarly(FIRST_USER_IN_ID_ORDER, 2)).toBe(false);
    expect(stopsEarly(FIRST_USER_IN_ID_ORDER, 1)).toBe(true);
    expect(stopsEarly('SELECT "public"."t"."limit" FROM "public"."t" WHERE "public"."t"."note" = \'LIMIT 1\' OFFSET $1', 1)).toBe(false);
  });

  it('reports the inner side of a Nested Loop under a LIMIT, which is walked again for every outer row, and passes its streamed outer side', () => {
    const outer: PlanNode = { 'Node Type': 'Index Only Scan', 'Index Name': 'users_pkey', 'Relation Name': 'users', Alias: 'u' };
    const inner = indexScan('league_memberships_user_id_status_idx', 'm', {});
    expect(findWholeScans({ 'Node Type': 'Limit', Plans: [nestedLoop(outer, inner)] }, INDEXES, { sql: FIRST_USER_IN_ID_ORDER }))
      .toEqual([{ table: 'league_memberships', how: 'walking every entry of league_memberships_user_id_status_idx, with no filter' }]);
  });

  it('reports a walk a LIMIT cannot stop because a Sort, Aggregate or bitmap between them reads every row first', () => {
    const walk: PlanNode = { 'Node Type': 'Index Only Scan', 'Index Name': 'users_pkey', 'Relation Name': 'users', Alias: 'users' };
    const bitmap: PlanNode = { 'Node Type': 'Bitmap Heap Scan', 'Relation Name': 'users', Alias: 'users', Plans: [{ 'Node Type': 'Bitmap Index Scan', 'Index Name': 'users_pkey' }] };
    for (const drained of [{ 'Node Type': 'Sort', Plans: [walk] }, { 'Node Type': 'Aggregate', Plans: [walk] }, { 'Node Type': 'Sort', Plans: [bitmap] }]) {
      expect(findWholeScans({ 'Node Type': 'Limit', Plans: [drained] }, INDEXES, { sql: FIRST_USER_IN_ID_ORDER })).toEqual(EVERY_USER_ROW);
    }
  });

  it('reports a walked join side when the table entered by a bound value is not joined to it', () => {
    const plan = nestedLoop(
      nestedLoop(
        indexScan('users_pkey', 'u', { Filter: '((timezone)::text = $2)' }),
        indexScan('league_memberships_user_id_status_idx', 'm', { 'Index Cond': '(user_id = u.id)' }),
      ),
      indexScan('leagues_pkey', 'l', { 'Index Cond': '(id = $1)' }),
    );
    expect(findWholeScans(plan, INDEXES)).toEqual([{ table: 'users', how: 'walking every entry of users_pkey and filtering' }]);
  });

  it('passes the joined side of a sort by a related column, walked whole on the test tables, when the driving side is entered by an IN list of bound values', () => {
    const plan = nestedLoop(
      indexScan('league_memberships_user_id_status_idx', 'm', { 'Index Cond': '(user_id = ANY (ARRAY[$1, $2]))' }),
      { 'Node Type': 'Materialize', Plans: [indexScan('users_pkey', 'u', {})] },
      '(u.id = m.user_id)',
    );
    expect(findWholeScans({ 'Node Type': 'Limit', Plans: [{ 'Node Type': 'Sort', Plans: [plan] }] }, INDEXES)).toEqual([]);
  });

  it('passes the same join when the IN list casts each bound value, to a one-word or multi-word type, and reports the walked side when one element of the list is not a bound value', () => {
    const joined = (inList: string): PlanNode => nestedLoop(
      indexScan('league_memberships_user_id_status_idx', 'm', { 'Index Cond': `(user_id = ANY (ARRAY[${inList}]))` }),
      { 'Node Type': 'Materialize', Plans: [indexScan('users_pkey', 'u', {})] },
      '(u.id = m.user_id)',
    );
    expect(findWholeScans(joined('($1)::uuid, ($2)::uuid'), INDEXES)).toEqual([]);
    expect(findWholeScans(joined('($1)::character varying, ($2)::character varying'), INDEXES)).toEqual([]);
    expect(findWholeScans(joined("$1, '00000000-0000-0000-0000-000000000000'::uuid"), INDEXES)).toEqual(EVERY_USER_ROW);
  });

  it('passes an OR filter only when an index serves every branch', () => {
    expect(findWholeScans(indexScan('users_pkey', 'users', { Filter: '((email ~~* $1) OR ((username)::text ~~* $2))' }), INDEXES)).toEqual([]);
    expect(findWholeScans(indexScan('users_pkey', 'users', { Filter: '((email ~~* $1) OR ((timezone)::text = $2))' }), INDEXES))
      .toEqual([{ table: 'users', how: 'walking every entry of users_pkey and filtering' }]);
    expect(findWholeScans(indexScan('users_pkey', 'users', { Filter: '((email ~~* $1) AND ((timezone)::text = $2))' }), INDEXES)).toEqual([]);
  });
});

describe('missing-index check against what the test database holds', () => {
  // A slot looked up for each event slot, in an OR the planner cannot turn into a join: whether
  // Postgres looks each slot up by its key or hashes every slot once follows how many event slots
  // it expects, which on the test database is whatever earlier tests left behind.
  const EVENT_SLOTS_WITH_A_LIVE_SLOT = 'SELECT "t"."id" FROM "public"."sport_event_slots" AS "t" WHERE "t"."sport_event_id" = $1 OR EXISTS ('
    + 'SELECT 1 FROM "public"."sport_league_season_competition_slots" AS "j" WHERE "j"."is_test_data" = $2 '
    + 'AND ("j"."sport_league_season_id", "j"."id") = ("t"."sport_league_season_id", "t"."sport_league_season_competition_slot_id"))';

  it('gives a statement the same findings before and after the test database gains rows and fresh statistics, so a run does not depend on what earlier files left', async () => {
    const before = await findUnindexedScans([sent(EVENT_SLOTS_WITH_A_LIVE_SLOT)]);
    // Leftover rows, as an earlier file in the shard leaves them: foreign keys unchecked, since only
    // the table's size matters here, and deleted again below.
    await getPrisma().$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
      await tx.$executeRawUnsafe(`INSERT INTO sport_event_slots (id, sport_event_id, sport_league_season_id, sport_league_season_competition_slot_id)
        SELECT md5('leftover.' || g)::uuid, md5('event.' || (g % 500))::uuid, md5('season.' || (g % 50))::uuid, md5('slot.' || g)::uuid
        FROM generate_series(1, 6000) AS g`);
    });
    try {
      await getPrisma().$executeRawUnsafe('ANALYZE sport_event_slots');
      expect(await findUnindexedScans([sent(EVENT_SLOTS_WITH_A_LIVE_SLOT)])).toEqual(before);
    } finally {
      await getPrisma().$executeRawUnsafe("DELETE FROM sport_event_slots WHERE id = ANY (SELECT md5('leftover.' || g)::uuid FROM generate_series(1, 6000) AS g)");
      await getPrisma().$executeRawUnsafe('ANALYZE sport_event_slots');
    }
  });
});
