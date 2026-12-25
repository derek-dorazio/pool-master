/**
 * #1243 — an app query that no index can serve fails the integration run, on any table but one
 * its model declares bounded (`/// Bounded:`, `bounded-tables.ts`).
 *
 * With test data a table scan is as fast as an index lookup, so a missing index never shows in a
 * timing. Postgres's plan does: with `enable_seqscan = off` the planner still reads a table whole
 * when no index can serve the filter, by a sequential scan or by walking a whole index.
 * `database-indexes.integration.ts` covers foreign keys; this covers every other `where`,
 * `orderBy` and join the app sends.
 *
 * How it works. The integration app runs on a Prisma client of its own, and every statement it
 * sends reaches `indexCheck.receive`; the tests' seeds, reads and cleanup use another client, so
 * they are never planned. When a test file ends, `describeUnindexedScans` plans each distinct
 * statement generically (`plan_cache_mode = force_generic_plan`, so no bound value shapes the
 * plan) and reports a whole read of a table its model does not declare `Bounded:` (`bounded-tables.ts`).
 *
 * A root admin grid that loads a whole table on purpose declares it on its route (`readsWhole`,
 * #2825). The app's routes are watched (`indexCheck.watch`): a statement whose every sending
 * was sent while a request of a route declaring its table was open is excused for that table, and
 * no other statement is. Query events carry no request (not even an async context), so the
 * declaring request open when its event arrives is how a statement is matched to its route (each
 * such request's response waits until its statements have all been reported).
 *
 * What it cannot tell apart: a statement another route or a background job sends while a declaring
 * request is open. That statement is excused with it only if every one of its sendings had such a
 * request open, so a job's read sent on its own anywhere in the file is still reported. Nothing
 * more is done to make concurrent requests exact: the check errs toward failing.
 *
 * Why not the query event's timestamp: the engine stamps an event when it hands it over, which can
 * be after the handler has gone on, so a time window drops statements its request sent. The marker
 * read (`reportedSoFar`) is answered after every earlier event, the same order the scaling tests
 * rely on.
 *
 * A route this file called that read its declared table whole in none of its statements is
 * reported: the declaration has outlived its read. Plans are made on the fixed plan database, so a
 * route's read plans the same in every file that calls it, and a declaring route always has its
 * scaling case (`check-query-scaling.mjs`), so no declaration goes uncalled. A repository test of
 * the read such a route makes runs it inside `indexCheck.readingWholeAs`, with the route's own
 * declaration: planned, excused and held to the same stale rule. These hooks live in the test
 * harness only; nothing is added to the app's request path.
 *
 * It plans on the plan database (`index-plan-database.ts`, #3070), never on the test database:
 * there every table has a fixed, realistic size and statistics analyzed once, so a statement gets
 * the same plan on every run whatever earlier files left behind or autovacuum did.
 *
 * Raw SQL lives here only, to ask Postgres for plans (Derek 2026-10-29: none in application code).
 */
import { randomUUID } from 'crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { reportedSoFar, statementShape } from './statement-log';
import { getPlanPrisma } from './index-plan-database';
import { BOUNDED_TABLES } from './bounded-tables';


/** An app statement as the check keeps it: its SQL and the first test that sent it. */
export interface Statement {
  sql: string;
  test: string;
  /**
   * The tables a declared whole read excuses for it: those every one of its sendings had a
   * request open declaring. Absent or empty, none.
   */
  readsWholeOf?: ReadonlySet<string>;
  /** The declaring routes open at any of its sendings, each with its declared table. */
  declaredBy?: ReadonlyMap<string, string>;
}

/** A route's declared whole read, by its `<METHOD> <url>`. */
interface DeclaredRead {
  route: string;
  table: string;
}

/**
 * The requests of routes declaring a whole read open now, by request id. Prisma hands a query
 * event over after its query is answered, and sometimes after the handler has gone on, so a
 * request stays open until every statement sent before its response has been reported
 * (`reportedSoFar`, a marker read whose event comes after theirs): the response waits for it.
 */
const openDeclaredReads = new Map<string, DeclaredRead>();
/** The declaring routes this file called, with each one's declared table. */
const calledDeclarations = new Map<string, string>();

/** The app's routes as the check watches them: a request's route declaration, and the hooks to add. */
interface WatchedApp {
  addHook(name: 'onRequest', hook: (request: WatchedRequest, reply: unknown, done: () => void) => void): unknown;
  addHook(name: 'onSend', hook: (request: WatchedRequest, reply: unknown, payload: unknown) => Promise<unknown>): unknown;
}
interface WatchedRequest {
  id: string;
  routeOptions: { method?: string | string[]; url?: string; config: { readsWhole?: { table: string } } };
}

/** A whole-table read the check found: where, how, and the first test that sent the statement. */
export interface ScanFinding {
  table: string;
  how: string;
  sql: string;
  test: string;
}

/** The app's statements in this file, first sending test kept, one per shape. */
const statements = new Map<string, Statement>();

export const indexCheck = {
  /** Wired to the app client's `$on('query')`. */
  receive(event: Prisma.QueryEvent): void {
    if (!/^\s*(SELECT|UPDATE|DELETE|WITH)\b/i.test(event.query)) return;
    const shape = statementShape(event.query);
    const open = [...openDeclaredReads.values()];
    const known = statements.get(shape);
    const declaredBy = new Map([...(known?.declaredBy ?? []), ...open.map((read) => [read.route, read.table] as const)]);
    const tablesNow = new Set(open.map((read) => read.table));
    const readsWholeOf = known === undefined ? tablesNow : new Set([...(known.readsWholeOf ?? [])].filter((table) => tablesNow.has(table)));
    statements.set(shape, { sql: known?.sql ?? event.query, test: known?.test ?? expect.getState().currentTestName ?? '(a hook)', readsWholeOf, declaredBy });
  },

  /** Watches the app's requests, before it is ready, so a statement is matched to the declaring route open when it was sent. */
  watch(app: WatchedApp): void {
    app.addHook('onRequest', (request, _reply, done) => {
      const declared = request.routeOptions.config.readsWhole;
      if (declared !== undefined) {
        const method = request.routeOptions.method;
        const route = `${Array.isArray(method) ? method.join(',') : String(method)} ${String(request.routeOptions.url)}`;
        openDeclaredReads.set(request.id, { route, table: declared.table });
        calledDeclarations.set(route, declared.table);
      }
      done();
    });
    // Before the response goes, so the test that sent the request sends nothing while it is open.
    app.addHook('onSend', async (request, _reply, payload) => {
      if (openDeclaredReads.has(request.id)) {
        await reportedSoFar();
        openDeclaredReads.delete(request.id);
      }
      return payload;
    });
  },

  /**
   * Runs a repository test's call of the read a declaring route makes, as that route's request
   * would: its statements, sent on the app client, are planned and excused for the declaration's
   * table only, and the test fails when none of them read that table whole. Pass the route's own
   * declaration, imported from the route, never a table named in the test.
   */
  async readingWholeAs<Result>(declaration: ReadsWholeDeclaration, read: () => Promise<Result>): Promise<Result> {
    const scope = `repository test "${expect.getState().currentTestName ?? '(a hook)'}"`;
    const id = randomUUID();
    openDeclaredReads.set(id, { route: scope, table: declaration.table });
    calledDeclarations.set(scope, declaration.table);
    try {
      return await read();
    } finally {
      await reportedSoFar();
      openDeclaredReads.delete(id);
    }
  },
};

/** A route's `readsWhole` declaration, as the check reads it. */
interface ReadsWholeDeclaration {
  readonly table: string;
}

/** One node of a Postgres `EXPLAIN (FORMAT JSON)` plan, with the fields the check reads. */
export interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  Alias?: string;
  'Index Name'?: string;
  'Index Cond'?: string;
  'Recheck Cond'?: string;
  Filter?: string;
  'Join Filter'?: string;
  'Hash Cond'?: string;
  'Merge Cond'?: string;
  Plans?: PlanNode[];
}

/** Postgres's EXPLAIN (FORMAT JSON) node, parsed for the fields the check reads. */
const PlanNodeSchema: z.ZodType<PlanNode> = z.lazy(() => z.object({
  'Node Type': z.string(),
  'Relation Name': z.string().optional(),
  Alias: z.string().optional(),
  'Index Name': z.string().optional(),
  'Index Cond': z.string().optional(),
  'Recheck Cond': z.string().optional(),
  Filter: z.string().optional(),
  'Join Filter': z.string().optional(),
  'Hash Cond': z.string().optional(),
  'Merge Cond': z.string().optional(),
  Plans: z.array(PlanNodeSchema).optional(),
}));

/**
 * An index's table, the column it leads on (null when it leads on an expression) and that
 * column's operator class, which says which comparisons the index can serve.
 */
export interface IndexLead {
  table: string;
  column: string | null;
  operatorClass: string;
}

/** A read of a whole table in one plan: the table and how the plan reads it. */
export interface WholeScan {
  table: string;
  how: string;
}

const INDEX_NODES = new Set(['Index Scan', 'Index Only Scan', 'Bitmap Index Scan']);

/** Every index in the schema, by name. */
export async function readIndexLeads(prisma: PrismaClient): Promise<Map<string, IndexLead>> {
  const rows = await prisma.$queryRaw<Array<{ index_name: string; table_name: string; column_name: string | null; operator_class: string }>>`
    SELECT index_class.relname AS index_name, table_class.relname AS table_name, lead_column.attname AS column_name,
      pg_opclass.opcname AS operator_class
    FROM pg_index
    JOIN pg_class index_class ON index_class.oid = pg_index.indexrelid
    JOIN pg_class table_class ON table_class.oid = pg_index.indrelid
    JOIN pg_namespace ON pg_namespace.oid = table_class.relnamespace AND pg_namespace.nspname = 'public'
    JOIN pg_opclass ON pg_opclass.oid = pg_index.indclass[0]
    LEFT JOIN pg_attribute lead_column ON lead_column.attrelid = pg_index.indrelid AND lead_column.attnum = pg_index.indkey[0]`;
  return new Map(rows.map((row) => [row.index_name, { table: row.table_name, column: row.column_name, operatorClass: row.operator_class }]));
}

/** The comparisons a btree index serves on its first column, as Postgres prints them. */
const BTREE_COMPARISON = String.raw`(?:<=|>=|=|<(?![>=])|>|IS NULL\b)`;
/** `LIKE` and `ILIKE`, which only a trigram index serves. */
const PATTERN_MATCH = String.raw`~~\*?`;
/**
 * One bound value in an IN list, possibly cast: `$1`, `($1)::text`, `($1)::"SomeEnum"`,
 * `($1)::character varying`. The cast runs to the next `,` or `]`, as Postgres prints multi-word types in full.
 */
const BOUND_ELEMENT = String.raw`\(*\$\d+\)*(?:::[^,\]]+?)?`;
/**
 * A bound value on the right of a comparison: `$1`, `ANY ($1)`, `($1)::"SomeEnum"`, or
 * `ANY (ARRAY[$1, $2])` for an IN list, where every element must be bound.
 */
const BOUND_VALUE = String.raw`\s*(?:ANY\s*\(\s*ARRAY\[\s*${BOUND_ELEMENT}(?:\s*,\s*${BOUND_ELEMENT})*\s*\]|(?:ANY\s*)?\(*\$\d+)`;

/**
 * Whether `text`, a condition or filter, compares `column` in a way an index leading on it with
 * `operatorClass` can serve: the column itself (optionally cast) on the left of the operator, not
 * inside a function such as `lower(...)`. The column may be qualified by `alias`; `bound` also
 * requires a bound value on the right.
 */
function comparesColumn(text: string, column: string, operatorClass: string, alias: string | undefined, bound: boolean): boolean {
  const name = alias === undefined ? `"?${column}"?` : `(?:${alias}\\.)?"?${column}"?`;
  const operator = operatorClass === 'gin_trgm_ops' ? PATTERN_MATCH : BTREE_COMPARISON;
  return new RegExp(`(?<!\\w)\\(\\s*${name}\\)?(?:::[\\w"]+)?\\s*${operator}${bound ? BOUND_VALUE : ''}`).test(text);
}

/** Whether a join condition anywhere in `conditions` matches `column` of the node's table, after its alias. */
function joinsOn(conditions: string, column: string, alias: string): boolean {
  const qualified = `\\b${alias}\\."?${column}"?\\b`;
  return new RegExp(`(?:=\\s*\\(*${qualified}|${qualified}\\)?(?:::[\\w"]+)?\\s*=)`).test(conditions);
}

/**
 * Splits `text` at `separator` (` AND ` or ` OR `) where it is not inside parentheses, after
 * dropping parentheses that wrap all of it.
 */
function splitTopLevel(text: string, separator: string): string[] {
  let body = text.trim();
  while (body.startsWith('(') && closingParen(body, 0) === body.length - 1) body = body.slice(1, -1).trim();
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let at = 0; at < body.length; at += 1) {
    if (body[at] === '(') depth += 1;
    else if (body[at] === ')') depth -= 1;
    else if (depth === 0 && body.startsWith(separator, at)) {
      parts.push(body.slice(start, at));
      start = at + separator.length;
    }
  }
  return [...parts, body.slice(start)].map((part) => part.trim()).filter((part) => part !== '');
}

function closingParen(text: string, open: number): number {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    if (text[at] === '(') depth += 1;
    else if (text[at] === ')') {
      depth -= 1;
      if (depth === 0) return at;
    }
  }
  return -1;
}

/**
 * Whether some index in `leads` could serve `condition`: a conjunction is served when one of its
 * terms is, a disjunction only when every branch is, and a single comparison when it compares a
 * column one of the indexes leads on by an operator that index serves.
 */
function servedBy(condition: string, leads: Array<IndexLead & { column: string }>, alias: string | undefined): boolean {
  const branches = splitTopLevel(condition, ' OR ');
  if (branches.length > 1) return branches.every((branch) => servedBy(branch, leads, alias));
  const terms = splitTopLevel(condition, ' AND ');
  if (terms.length > 1) return terms.some((term) => servedBy(term, leads, alias));
  const comparison = `(${terms[0] ?? ''})`;
  return leads.some((index) => comparesColumn(comparison, index.column, index.operatorClass, alias, false));
}

/** The aliases a condition names, among the plan's: qualified columns, and `own` when it names a bare one. */
function aliasesIn(text: string, aliases: Set<string>, own: string | undefined): Set<string> {
  const named = new Set([...text.matchAll(/\b(\w+)\./g)].map((match) => match[1]).filter((alias) => aliases.has(alias)));
  if (own !== undefined) named.add(own);
  return named;
}

/**
 * The aliases joined to `start` through the plan's conditions: a condition that names two aliases
 * joins them, whichever node carries it.
 */
function joinedAliases(start: string, nodes: PlanNode[], heapOf: Map<PlanNode, PlanNode>): Set<string> {
  const aliases = new Set(nodes.map((node) => node.Alias).filter((alias) => alias !== undefined));
  const groups = nodes.flatMap((node) => {
    const own = node.Alias ?? heapOf.get(node)?.Alias;
    return [
      ...[node['Index Cond'], node['Recheck Cond'], node.Filter].filter((text) => text !== undefined).map((text) => aliasesIn(text, aliases, own)),
      ...[node['Join Filter'], node['Hash Cond'], node['Merge Cond']].filter((text) => text !== undefined).map((text) => aliasesIn(text, aliases, undefined)),
    ];
  });
  const reached = new Set([start]);
  for (let grew = true; grew;) {
    grew = false;
    for (const group of groups) {
      if ([...group].some((alias) => reached.has(alias)) && [...group].some((alias) => !reached.has(alias))) {
        for (const alias of group) reached.add(alias);
        grew = true;
      }
    }
  }
  return reached;
}

function flatten(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(flatten)];
}

function tableOf(node: PlanNode, indexes: Map<string, IndexLead>): string | undefined {
  return node['Relation Name'] ?? (node['Index Name'] === undefined ? undefined : indexes.get(node['Index Name'])?.table);
}

function ownConditions(node: PlanNode): string {
  return [node['Index Cond'], node['Recheck Cond'], node.Filter].filter((text) => text !== undefined).join(' ');
}

function indexesOn(table: string, indexes: Map<string, IndexLead>): Array<IndexLead & { column: string }> {
  return [...indexes.values()].filter((index): index is IndexLead & { column: string } => index.table === table && index.column !== null);
}

/**
 * Whether some node of the plan other than `walked`, on a table joined to it, filters its table by
 * a bound value an index on it could look up.
 */
function enteredByBoundValue(walked: PlanNode, walkedAlias: string, nodes: PlanNode[], indexes: Map<string, IndexLead>, heapOf: Map<PlanNode, PlanNode>): boolean {
  const joined = joinedAliases(walkedAlias, nodes, heapOf);
  return nodes.some((node) => {
    const alias = node.Alias ?? heapOf.get(node)?.Alias;
    const table = node === walked || alias === walkedAlias || alias === undefined || !joined.has(alias) ? undefined : tableOf(node, indexes);
    if (table === undefined) return false;
    const text = ownConditions(node);
    return indexesOn(table, indexes).some((index) => comparesColumn(text, index.column, index.operatorClass, alias, true));
  });
}

/**
 * Whether an index the table has could serve the read the planner served by walking another
 * index. On a table of a few test rows the planner may walk one index for its order and filter,
 * use a later column of another, or walk this side of a join and look the other side up, rather
 * than use the index that serves the read. That index exists, so nothing is missing, when:
 * - the node's own conditions are served by some index on the table (`servedBy`); or
 * - the plan joins the table by a column some index on it leads on, and a table joined to it is
 *   filtered by a bound value an index on that table could look up, so the read could start there.
 */
function anotherIndexServes(node: PlanNode, table: string, nodes: PlanNode[], indexes: Map<string, IndexLead>, heapOf: Map<PlanNode, PlanNode>): boolean {
  // A Bitmap Index Scan's rows are filtered by the Bitmap Heap Scan above it, which names the table.
  const heap = heapOf.get(node);
  const own = [node['Index Cond'], heap?.['Recheck Cond'], heap?.Filter, node.Filter].filter((text) => text !== undefined);
  const alias = node.Alias ?? heap?.Alias;
  const leads = indexesOn(table, indexes);
  if (own.length > 0 && servedBy(own.map((text) => `(${text})`).join(' AND '), leads, alias)) return true;
  if (alias === undefined) return false;
  const conditions = nodes.filter((other) => other !== node).map((other) => [ownConditions(other), other['Join Filter'], other['Hash Cond'], other['Merge Cond']].join(' ')).join(' ');
  return leads.some((index) => joinsOn(conditions, index.column, alias)) && enteredByBoundValue(node, alias, nodes, indexes, heapOf);
}

/**
 * The whole-table reads in a plan. With sequential scans off the planner still reads a table
 * whole when no index serves its filter, in one of four ways: a sequential scan; walking an index
 * by a condition on a column it does not lead on; walking an index for its order and filtering
 * every row; or walking an index with no condition at all, which reads every row unless a `Limit`
 * above it stops the walk early. Only a `LIMIT` of `sql` stops early: Prisma ends every
 * `findMany` and `count()` with an `OFFSET`, which plans as a `Limit` too and stops nothing. The
 * plan does not say which clause a `Limit` came from, so its Limits are trusted only when every
 * one of them can stand for a `LIMIT` (`stopsEarly`).
 */
export function findWholeScans(plan: PlanNode, indexes: Map<string, IndexLead>, { sql = '' }: { sql?: string } = {}): WholeScan[] {
  const nodes = flatten(plan);
  const heapOf = new Map<PlanNode, PlanNode>();
  for (const heap of nodes.filter((node) => node['Node Type'] === 'Bitmap Heap Scan')) {
    for (const child of flatten(heap).slice(1)) heapOf.set(child, heap);
  }
  const limits = nodes.filter((node) => node['Node Type'] === 'Limit');
  const underLimit = new Set(stopsEarly(sql, limits.length) ? limits.flatMap(streamedFrom) : []);
  const scans: WholeScan[] = [];
  for (const node of nodes) {
    const index = node['Index Name'] === undefined ? undefined : indexes.get(node['Index Name']);
    if (node['Node Type'] === 'Seq Scan' && node['Relation Name']) {
      scans.push({ table: node['Relation Name'], how: 'a sequential scan' });
    } else if (INDEX_NODES.has(node['Node Type']) && index && !anotherIndexServes(node, index.table, nodes, indexes, heapOf)) {
      const condition = node['Index Cond'];
      if (condition === undefined && node.Filter !== undefined) {
        scans.push({ table: index.table, how: `walking every entry of ${String(node['Index Name'])} and filtering` });
      } else if (condition === undefined && !underLimit.has(node)) {
        scans.push({ table: index.table, how: `walking every entry of ${String(node['Index Name'])}, with no filter` });
      } else if (condition !== undefined && index.column !== null && !constrainsLead(condition, index.column)) {
        scans.push({ table: index.table, how: `walking all of ${String(node['Index Name'])}, which leads on ${index.column}` });
      }
    }
  }
  return scans;
}

/**
 * Nodes that read every row of their input before returning one, so a `Limit` above them cannot
 * stop a walk below them. A bitmap is built from the whole index scan before its heap is read.
 */
const DRAINING_NODES = new Set(['Sort', 'Incremental Sort', 'Aggregate', 'Hash', 'Materialize', 'SetOp', 'WindowAgg', 'Bitmap Heap Scan']);

/**
 * The nodes under `limit` that it can stop early: those reached without passing a draining node,
 * nor the inner side of a Nested Loop, which is read again for every outer row. The outer side
 * still streams.
 */
function streamedFrom(limit: PlanNode): PlanNode[] {
  const children = limit['Node Type'] === 'Nested Loop' ? (limit.Plans ?? []).slice(0, 1) : limit.Plans ?? [];
  return children.flatMap((child) => (DRAINING_NODES.has(child['Node Type']) ? [] : [child, ...streamedFrom(child)]));
}

/**
 * Whether each of a plan's `limitNodes` Limits can stand for a `LIMIT` of `sql`. Postgres plans a
 * Limit for a `LIMIT` and for an `OFFSET` alone and does not say which, so a statement with an
 * `OFFSET` that has no `LIMIT`, or with more Limits than `LIMIT`s, counts as unlimited.
 */
export function stopsEarly(sql: string, limitNodes: number): boolean {
  // A quoted identifier or string literal such as "limit" is not a clause.
  const clauses = sql.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/g, '');
  const limitClauses = [...clauses.matchAll(/\bLIMIT\b/gi)].length;
  const offsetsAlone = [...clauses.matchAll(/\bOFFSET\b/gi)].length - [...clauses.matchAll(/\bLIMIT\s+\S+\s+OFFSET\b/gi)].length;
  return limitClauses > 0 && offsetsAlone === 0 && limitNodes <= limitClauses;
}

/** Whether an index condition constrains the index's first column: Postgres prints it first in its clause. */
function constrainsLead(condition: string, column: string): boolean {
  return new RegExp(`\\(\\s*"?${column}"?\\b`).test(condition);
}

/** The tables Postgres would read whole for `sql` with sequential scans off, planned without its values. */
export async function planWholeScans(prisma: PrismaClient, sql: string, indexes: Map<string, IndexLead>): Promise<WholeScan[]> {
  const parameters = Math.max(0, ...[...sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])));
  const values = parameters === 0 ? '' : `(${Array.from({ length: parameters }, () => 'NULL').join(', ')})`;
  // A prepared statement outlives its transaction, so each gets a name of its own.
  const name = `index_check_${randomUUID().replace(/-/g, '')}`;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
    await tx.$executeRawUnsafe('SET LOCAL plan_cache_mode = force_generic_plan');
    await tx.$executeRawUnsafe(`PREPARE ${name} AS ${sql}`);
    // The plan comes back as text and is parsed here: a deep plan's JSON column overruns the
    // Prisma engine's deserialiser recursion limit ("recursion limit exceeded"), JSON.parse's does not.
    await tx.$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION pg_temp.index_check_plan(statement text) RETURNS text LANGUAGE plpgsql AS $plan$
        DECLARE plan text;
        BEGIN EXECUTE 'EXPLAIN (FORMAT JSON) ' || statement INTO plan; RETURN plan; END
      $plan$`,
    );
    const [row] = await tx.$queryRawUnsafe<Array<{ plan: string }>>('SELECT pg_temp.index_check_plan($1) AS plan', `EXECUTE ${name}${values}`);
    await tx.$executeRawUnsafe(`DEALLOCATE ${name}`);
    const [explained] = z.array(z.object({ Plan: PlanNodeSchema })).parse(JSON.parse(row.plan));
    return findWholeScans(explained.Plan, indexes, { sql });
  });
}

/** What the check found among a file's statements: the unexcused whole reads, and the declaring routes whose whole read was met. */
export interface UnindexedScans {
  findings: ScanFinding[];
  /** The `<METHOD> <url>` of each declaring route one of whose statements read its declared table whole. */
  declarationsMet: Set<string>;
}

/** The whole-table reads of growing tables, among `sent`, that no bound on the model and no declaring route excuses. */
export async function findUnindexedScans(sent: Iterable<Statement>): Promise<ScanFinding[]> {
  return (await planUnindexedScans(sent)).findings;
}

/** `findUnindexedScans`, and which declaring routes' whole reads were met. */
export async function planUnindexedScans(sent: Iterable<Statement>): Promise<UnindexedScans> {
  const prisma = getPlanPrisma();
  const indexes = await readIndexLeads(prisma);
  const findings: ScanFinding[] = [];
  const declarationsMet = new Set<string>();
  for (const statement of sent) {
    for (const scan of await planWholeScans(prisma, statement.sql, indexes)) {
      if (BOUNDED_TABLES.has(scan.table)) continue;
      for (const [route, table] of statement.declaredBy ?? []) if (table === scan.table) declarationsMet.add(route);
      if (statement.readsWholeOf?.has(scan.table) === true) continue;
      findings.push({ ...scan, sql: statement.sql, test: statement.test });
    }
  }
  return { findings, declarationsMet };
}

/**
 * Plans the app's statements of this test file and forgets them for the next. The failure to
 * report, or null when every query on a growing table can use an index.
 */
export async function describeUnindexedScans(): Promise<string | null> {
  const { findings, declarationsMet } = await planUnindexedScans(statements.values());
  const outlived = [...calledDeclarations].filter(([route]) => !declarationsMet.has(route));
  statements.clear();
  calledDeclarations.clear();
  return describeScanFailures(findings, outlived);
}

/** The failure text for unexcused whole reads and for declarations no statement of their route needed, or null when there are neither. */
export function describeScanFailures(findings: readonly ScanFinding[], outlived: ReadonlyArray<readonly [string, string]>): string | null {
  const parts: string[] = [];
  if (findings.length > 0) {
    parts.push(
      `${String(findings.length)} queries read a growing table whole, with no index for their filter (rules/model-change-rules.md *Indexes Follow The Reads And The Foreign Keys*):`,
      ...findings.map((finding) => `- ${finding.table}, read by ${finding.how}, sent in "${finding.test}":\n    ${finding.sql}`),
      'Add the index its filter needs. A table only a migration, a root admin or the calendar adds rows to says so on its model (`/// Bounded:`); '
        + 'a root admin grid the owner decided loads whole declares `readsWhole` on its route.',
    );
  }
  if (outlived.length > 0) {
    parts.push(
      `${String(outlived.length)} routes declare a whole read that none of their statements made in this file: delete the declaration (rules/model-change-rules.md *Indexes Follow The Reads And The Foreign Keys*):`,
      ...outlived.map(([route, table]) => `- ${route} declares it reads ${table} whole`),
    );
  }
  return parts.length === 0 ? null : parts.join('\n');
}
