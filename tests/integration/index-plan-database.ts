/**
 * #3070, #2840 — the database the index check plans on: the schema, the migrations' own rows, and
 * a fixed number of synthetic rows in every growing table, analyzed once and never written again.
 *
 * The check used to plan on the test database, whose statistics follow what earlier files left and
 * when autovacuum last ran, so one statement walked a whole index on one run and used the right one
 * on the next (seven of the ten red runs on main on 2026-12-10). Planned here, a statement gets the
 * same plan on every run, and on tables at a realistic size rather than a near-empty one.
 *
 * No test reads these rows, and nothing writes them after setup: the app and the tests use the test
 * database, and only `index-check.ts` connects here, to plan. The one exception is the index
 * check's own test, which creates a probe index here and drops it in the same test; that is safe
 * only because the integration lane runs one file at a time (`maxWorkers: 1`), so no other file
 * plans while the probe exists. The rows are not valid data (check
 * constraints are dropped and foreign keys go unchecked while they are written); they exist only to
 * give every table a size and its columns a spread of values.
 *
 * Built once per Jest run by `global-setup.cjs`, and kept between local runs while the migrations
 * and this file are unchanged.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

const ROOT = path.resolve(__dirname, '../..');
const SCHEMA = path.join(ROOT, 'packages/core-api/prisma/schema.prisma');
const MIGRATIONS = path.join(ROOT, 'packages/core-api/prisma/migrations');

/**
 * Reference data: tables a migration or a root admin writes a handful of rows into, which stay
 * small however many leagues sign up. Every other table grows with customer data or with each
 * season's sport data, so a new table is checked unless it is listed here.
 *
 * `sport_league_provider_mappings` (#1997) is listed although it joins two tables: a root admin
 * writes it, about one row per sport league and provider league, so it stays as small as
 * `sport_leagues`; and its reads are by `sport_league_id` or `provider_league_id`, which its
 * unique key and its index serve.
 */
export const REFERENCE_TABLES = new Set([
  '_prisma_migrations', 'sports', 'sport_leagues', 'contest_config_templates',
  'event_pages', 'event_page_offers', 'platform_runtime_configs', 'platform_runtime_config_history',
  'platform_tier_profiles', 'platform_pricing_profiles', 'platform_scoring_profiles', 'platform_scoring_profile_weights', 'platform_rating_profiles', 'platform_championship_profiles', 'providers', 'provider_leagues', 'sport_league_provider_mappings',
]);

/**
 * How many rows each growing table holds, the migrations' own rows included. A table not listed
 * holds `DEFAULT_ROWS`, or what its migrations wrote if that is more.
 *
 * The numbers keep the proportions of a site some years in: many slots to a Season, many entries
 * to a contest, many picks to an entry, and sport data that outgrows the definitions it is made
 * from. None passes 30,000, the rows `ANALYZE` samples at the default statistics target, so it
 * reads every row and the statistics, and with them the plans, come out the same on every run.
 */
const DEFAULT_ROWS = 1_000;
const ROWS: Readonly<Record<string, number>> = {
  // Customers: users join leagues and squads; leagues run contests, and entries hold picks.
  users: 10_000,
  refresh_tokens: 10_000,
  leagues: 1_000,
  league_memberships: 15_000,
  league_invitations: 5_000,
  squads: 10_000,
  squad_memberships: 12_000,
  contests: 3_000,
  contest_season_slots: 12_000,
  contest_sport_events: 6_000,
  contest_entries: 15_000,
  contest_entry_slots: 30_000,
  contest_entry_picks: 30_000,
  contest_entry_standings: 15_000,
  contest_entry_slot_standings: 30_000,
  contest_entry_round_match_predictions: 30_000,
  email_messages: 30_000,
  background_jobs: 30_000,
  // Sport data: Seasons and their slots accrue every year; events, games and players far more.
  sport_league_seasons: 300,
  sport_league_season_phases: 600,
  sport_league_season_competitions: 800,
  sport_league_season_competition_slots: 12_000,
  sport_league_season_competition_slot_bracket_seats: 6_000,
  sport_league_season_teams: 6_000,
  sport_events: 3_000,
  sport_event_slots: 6_000,
  sport_event_rounds: 6_000,
  sport_event_round_matches: 20_000,
  sport_event_round_match_sides: 30_000,
  sport_event_round_match_games: 20_000,
  sport_event_round_match_game_side_results: 30_000,
  sport_event_round_match_game_player_scores: 30_000,
  sport_event_round_match_game_player_stats: 30_000,
  participants: 15_000,
  participant_provider_mappings: 15_000,
  sport_event_participants: 30_000,
  sport_event_participant_standings: 30_000,
  provider_sync_runs: 30_000,
  provider_sync_findings: 5_000,
  // Championship years: one row per calendar year; each league closes one a year, with a
  // standing per squad.
  championship_years: 10,
  league_championship_years: 5_000,
  league_championship_year_standings: 30_000,
};

export function rowsFor(table: string): number {
  return ROWS[table] ?? DEFAULT_ROWS;
}

/** The plan database's URL: the test database's, with `_index_plan` after its name. */
export function planDatabaseUrl(testUrl: string): string {
  const url = new URL(testUrl);
  url.pathname = `${url.pathname}_index_plan`;
  return url.toString();
}

function testDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required to build the index check\'s plan database.');
  return url;
}

/** Changes when a migration or this file does, so a kept plan database is rebuilt. */
function buildKey(): string {
  const hash = createHash('sha256').update(readFileSync(__filename));
  for (const name of readdirSync(MIGRATIONS).sort()) {
    const sql = path.join(MIGRATIONS, name, 'migration.sql');
    hash.update(name);
    try {
      hash.update(readFileSync(sql));
    } catch {
      // migration_lock.toml and other files that are not a migration.
    }
  }
  return `index-plan ${hash.digest('hex').slice(0, 16)}`;
}

interface Column {
  table_name: string;
  column_name: string;
  is_nullable: 'YES' | 'NO';
  data_type: string;
  udt_name: string;
  character_maximum_length: number | null;
  ordinal_position: number;
}

interface ForeignColumn {
  table_name: string;
  column_name: string;
  parent_table: string;
  parent_column: string;
}

const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/**
 * A deterministic value for row `g` of a column of this type. A user-defined type is an enum, cycled
 * through its values, or an extension's text type such as `citext`, given text.
 */
function valueFor(column: Column, enums: ReadonlySet<string>): string {
  const seed = `'${column.table_name}.${column.column_name}.' || g`;
  switch (column.data_type) {
    case 'uuid': return `md5(${seed})::uuid`;
    case 'integer': case 'bigint': case 'smallint': return 'g';
    case 'numeric': case 'double precision': case 'real': return '(g % 1000)';
    case 'boolean': return '(g % 2 = 0)';
    case 'timestamp with time zone': case 'timestamp without time zone': return `(timestamptz '2025-01-01' + g * interval '17 minutes')`;
    case 'date': return `(date '2025-01-01' + (g % 3000))`;
    case 'jsonb': case 'json': return `'{}'::${column.data_type}`;
    case 'ARRAY': return `'{}'::${quote(column.udt_name.replace(/^_/, ''))}[]`;
    case 'USER-DEFINED': return enums.has(column.udt_name)
      ? `(enum_range(NULL::${quote(column.udt_name)}))[1 + g % array_length(enum_range(NULL::${quote(column.udt_name)}), 1)]`
      : `md5(${seed})::${quote(column.udt_name)}`;
    case 'character': return `left(md5(${seed}), ${String(column.character_maximum_length ?? 1)})`;
    default: return column.character_maximum_length === null
      ? `md5(${seed})`
      : `left(md5(${seed}), ${String(column.character_maximum_length)})`;
  }
}

/** Parents before children, so a child's keys are drawn from rows its parents already hold. */
function fillOrder(tables: string[], foreign: ForeignColumn[]): string[] {
  const parentsOf = new Map(tables.map((table) => [table, new Set<string>()]));
  for (const link of foreign) {
    if (link.parent_table !== link.table_name) parentsOf.get(link.table_name)?.add(link.parent_table);
  }
  const ordered: string[] = [];
  const placed = new Set<string>();
  while (ordered.length < tables.length) {
    const ready = tables.filter((table) => !placed.has(table) && [...(parentsOf.get(table) ?? [])].every((parent) => placed.has(parent) || !parentsOf.has(parent)));
    // A cycle: place the rest alphabetically; their keys fall back to values of their own.
    const next = ready.length > 0 ? ready : tables.filter((table) => !placed.has(table)).slice(0, 1);
    for (const table of next) {
      ordered.push(table);
      placed.add(table);
    }
  }
  return ordered;
}

/** The INSERT that brings `table` up to `wanted` rows, drawing each foreign key from its parent's rows. */
function insertFor(table: string, columns: Column[], foreign: ForeignColumn[], enums: ReadonlySet<string>, first: number, last: number): string {
  const links = new Map(foreign.filter((link) => link.table_name === table).map((link) => [link.column_name, link]));
  const keySets = [...links.values()].map((link, index) => ({ link, alias: `k${String(index)}` }));
  const expressions = columns.map((column) => {
    const own = valueFor(column, enums);
    const keySet = keySets.find(({ link }) => link.column_name === column.column_name);
    const value = keySet === undefined
      ? own
      : `coalesce(${keySet.alias}.keys[1 + g % greatest(cardinality(${keySet.alias}.keys), 1)], ${own})`;
    // About half of an optional column's rows are empty, as most optional facts are.
    return column.is_nullable === 'YES' ? `CASE WHEN g % 2 = 0 THEN NULL ELSE ${value} END` : value;
  });
  const keyReads = keySets.map(({ link, alias }) => `CROSS JOIN (SELECT array_agg(${quote(link.parent_column)} ORDER BY ${quote(link.parent_column)}) AS keys FROM ${quote(link.parent_table)}) AS ${alias}`);
  return [
    `INSERT INTO ${quote(table)} (${columns.map((column) => quote(column.column_name)).join(', ')})`,
    `SELECT ${expressions.join(', ')}`,
    `FROM generate_series(${String(first)}, ${String(last)}) AS g`,
    ...keyReads,
    'ON CONFLICT DO NOTHING',
  ].join('\n');
}

/** How many times a table short of its count is topped up with fresh rows before it is left short. */
const FILL_PASSES = 5;

/**
 * Fills every growing table to its row count, then analyzes and freezes every table. Answers the
 * tables left short: a row that would repeat a unique key is skipped, so a table whose unique keys
 * allow fewer rows than its count (one row per league and enum value, say) stops there.
 */
async function fill(plan: PrismaClient): Promise<string[]> {
  const columns = await plan.$queryRawUnsafe<Column[]>(`
    SELECT c.table_name, c.column_name, c.is_nullable, c.data_type, c.udt_name, c.character_maximum_length, c.ordinal_position
    FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.is_generated = 'NEVER'
    ORDER BY c.table_name, c.ordinal_position`);
  const foreign = await plan.$queryRawUnsafe<ForeignColumn[]>(`
    SELECT child.relname AS table_name, child_column.attname AS column_name, parent.relname AS parent_table, parent_column.attname AS parent_column
    FROM pg_constraint
    JOIN pg_class child ON child.oid = pg_constraint.conrelid
    JOIN pg_class parent ON parent.oid = pg_constraint.confrelid
    JOIN LATERAL unnest(pg_constraint.conkey, pg_constraint.confkey) AS pair(child_number, parent_number) ON true
    JOIN pg_attribute child_column ON child_column.attrelid = child.oid AND child_column.attnum = pair.child_number
    JOIN pg_attribute parent_column ON parent_column.attrelid = parent.oid AND parent_column.attnum = pair.parent_number
    WHERE pg_constraint.contype = 'f' AND pg_constraint.connamespace = 'public'::regnamespace`);
  const tables = [...new Set(columns.map((column) => column.table_name))].filter((table) => !REFERENCE_TABLES.has(table));
  const enums = new Set((await plan.$queryRawUnsafe<Array<{ name: string }>>("SELECT typname AS name FROM pg_type WHERE typtype = 'e'")).map((row) => row.name));
  const short: string[] = [];

  // Check constraints never change a plan here, and synthetic rows would break them.
  const checks = await plan.$queryRawUnsafe<Array<{ table_name: string; name: string }>>(`
    SELECT conrelid::regclass::text AS table_name, conname AS name FROM pg_constraint
    WHERE contype = 'c' AND connamespace = 'public'::regnamespace`);
  for (const check of checks) await plan.$executeRawUnsafe(`ALTER TABLE ${check.table_name} DROP CONSTRAINT ${quote(check.name)}`);

  await plan.$transaction(async (tx) => {
    // Foreign keys are kept, as the planner reads them for join sizes, but not enforced.
    await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
    const countOf = async (table: string): Promise<number> => {
      const [{ count }] = await tx.$queryRawUnsafe<Array<{ count: number }>>(`SELECT count(*)::int AS count FROM ${quote(table)}`);
      return count;
    };
    for (const table of fillOrder(tables, foreign)) {
      const wanted = rowsFor(table);
      const tableColumns = columns.filter((column) => column.table_name === table);
      // Each pass numbers its rows after the last pass's, so a skipped key is tried with new values.
      let next = (await countOf(table)) + 1;
      for (let pass = 0, count = next - 1; pass < FILL_PASSES && count < wanted; pass += 1) {
        const last = next + (wanted - count) - 1;
        await tx.$executeRawUnsafe(insertFor(table, tableColumns, foreign, enums, next, last));
        next = last + 1;
        count = await countOf(table);
      }
      if (await countOf(table) < wanted) short.push(`${table} (${String(await countOf(table))} of ${String(wanted)})`);
    }
  }, { timeout: 600_000 });

  // Nothing writes here again, so autovacuum never has a reason to; switched off all the same,
  // since a later vacuum or analyze could change a plan.
  for (const table of [...new Set(columns.map((column) => column.table_name))]) {
    await plan.$executeRawUnsafe(`ALTER TABLE ${quote(table)} SET (autovacuum_enabled = false)`);
  }
  await plan.$executeRawUnsafe('VACUUM (FREEZE, ANALYZE)');
  return short;
}

/**
 * Builds the plan database, or keeps the one already there when it was built from the same
 * migrations and this same file.
 */
export async function preparePlanDatabase(): Promise<void> {
  const testUrl = testDatabaseUrl();
  const planUrl = planDatabaseUrl(testUrl);
  const name = new URL(planUrl).pathname.slice(1);
  const key = buildKey();
  const admin = new PrismaClient({ datasourceUrl: testUrl });
  try {
    const kept = await admin.$queryRawUnsafe<Array<{ comment: string | null }>>(
      'SELECT shobj_description(oid, \'pg_database\') AS comment FROM pg_database WHERE datname = $1', name);
    if (kept.at(0)?.comment === key) return;
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${quote(name)} WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE ${quote(name)}`);
  } finally {
    await admin.$disconnect();
  }
  execFileSync('npx', ['prisma', 'migrate', 'deploy', `--schema=${SCHEMA}`], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: planUrl },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const plan = new PrismaClient({ datasourceUrl: planUrl });
  try {
    const short = await fill(plan);
    // Logged, not failed: these tables are as full as their unique keys allow, the same on every run.
    if (short.length > 0) console.log(`Index check plan database: ${String(short.length)} tables below their row count, capped by unique keys: ${short.join(', ')}`);
    // Written last, so a build that failed part way is rebuilt by the next run.
    await plan.$executeRawUnsafe(`COMMENT ON DATABASE ${quote(name)} IS '${key}'`);
  } finally {
    await plan.$disconnect();
  }
}

let planClient: PrismaClient | undefined;

/** The client the index check plans with. Plans only: nothing may write through it. */
export function getPlanPrisma(): PrismaClient {
  planClient ??= new PrismaClient({ datasourceUrl: planDatabaseUrl(testDatabaseUrl()) });
  return planClient;
}

export async function disconnectPlanPrisma(): Promise<void> {
  await planClient?.$disconnect();
  planClient = undefined;
}
