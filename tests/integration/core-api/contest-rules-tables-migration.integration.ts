/**
 * #2120 — the migration that moves a template's and a contest's rules out of config_json into typed
 * tables applies to a database that already holds contests of every type, as QA's does, against real
 * Postgres. A scratch database gets every migration before it and the rows the old model allowed; its
 * guards are run against rows they must refuse, each in a transaction rolled back; then the migration
 * is applied and the rows it leaves are read back with the new client.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { ContestType, PickEmMode, type ContestRules } from '@poolmaster/shared/domain';
import { RULES_CONFIGURATION_INCLUDE, toContestRules } from '../../../packages/core-api/src/adapters/contest-rules-rows';
import { getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { instanceOf } from '../../support/narrow';

const PRISMA_DIR = join(__dirname, '../../../packages/core-api/prisma');
const CORE_API_DIR = join(__dirname, '../../../packages/core-api');
const MIGRATION = '20271219000600_contest_rules_tables';
/** A later migration adding a rules column that `RULES_CONFIGURATION_INCLUDE` reads. */
const RANKED_TOP_N_MIGRATION = '20271219001200_ranked_pick_em_poll';
const SCRATCH_DATABASE = `poolmaster_migration_${randomUUID().slice(0, 8)}_test`;
const MIGRATION_SQL = readFileSync(join(PRISMA_DIR, 'migrations', MIGRATION, 'migration.sql'), 'utf8');
/** The migration's guards: its first statement, one DO block that runs before any DDL. */
const GUARDS = MIGRATION_SQL.slice(MIGRATION_SQL.indexOf('DO $$'), MIGRATION_SQL.indexOf('END $$;') + 'END $$;'.length);

const LEAGUE_ID = randomUUID();

/** A contest of each case the old model allowed, with the rules document its configuration held. */
const CONTESTS = {
  tiered: { contestType: ContestType.TIERED, doc: { contestType: 'TIERED', picksPerTier: 2, countedScores: 4 } },
  clutchCard: { contestType: ContestType.CLUTCH_CARD, doc: { contestType: 'CLUTCH_CARD', picksPerTier: 1, countedScores: 3 } },
  budget: { contestType: ContestType.BUDGET_PICK, doc: { contestType: 'BUDGET_PICK', rosterSize: 6, countedScores: 4 } },
  randomDraw: { contestType: ContestType.RANDOM_DRAW, doc: { contestType: 'RANDOM_DRAW', picksPerEntry: 3, countedScores: 2 } },
  pickEm: { contestType: ContestType.PICK_EM, doc: { contestType: 'PICK_EM', mode: 'CONFIDENCE' } },
  bracket: { contestType: ContestType.BRACKET, doc: { contestType: 'BRACKET' } },
  squares: { contestType: ContestType.SQUARES, doc: { contestType: 'SQUARES', maxSquaresPerEntry: 10 } },
  survivorBare: { contestType: ContestType.SURVIVOR, doc: { contestType: 'SURVIVOR' } },
  survivorSet: { contestType: ContestType.SURVIVOR, doc: { contestType: 'SURVIVOR', lives: 2, reuseTeamsOnceAllUsed: false } },
  // Keys zod stripped on read and nothing uses: retired (#2172), moved to the scoring row (#2018), or never read.
  staleKeys: {
    contestType: ContestType.PICK_EM,
    doc: { contestType: 'PICK_EM', mode: 'STRAIGHT_UP', againstTheSpread: false, scoring: { scoringDefinition: 'CORRECT_PICK' }, selectionType: 'GAME', startsAtRound: 1, tiersUsed: 3 },
  },
} as const;
type ContestCase = keyof typeof CONTESTS;
const contestIds = Object.fromEntries(Object.keys(CONTESTS).map((key) => [key, randomUUID()])) as Record<ContestCase, string>;

let workDir = '';
let scratchUrl = '';

/** The test database's URL naming another database on the same server. */
function urlOf(database: string): string {
  const url = new URL(process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/poolmaster_test');
  url.pathname = `/${database}`;
  return url.toString();
}

function prismaCli(args: string[]): void {
  const run = spawnSync('npx', ['prisma', ...args], { cwd: CORE_API_DIR, env: { ...process.env, DATABASE_URL: scratchUrl }, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`prisma ${args.join(' ')} failed:\n${run.stdout}\n${run.stderr}`);
}

/** A contest of this case with its configuration: the configuration's scoring row first, then the contest on any Season. */
function contestRowsSql(key: ContestCase, doc: object | null): string {
  const { contestType } = CONTESTS[key];
  const id = contestIds[key];
  const scoringId = randomUUID();
  const scoringDefinition = contestType === ContestType.SQUARES ? 'SQUARES_PERIOD_WIN' : 'CORRECT_PICK';
  return `
INSERT INTO "contest_scoring_configurations" ("id", "scoring_definition", "updated_at") VALUES ('${scoringId}', '${scoringDefinition}', now());
INSERT INTO "contests" ("id", "league_id", "name", "contest_type", "sport_league_season_id", "championship_year", "updated_at")
  SELECT '${id}', '${LEAGUE_ID}', 'Rules ${key}', '${contestType}', "id", "championship_year", now() FROM "sport_league_seasons" ORDER BY "id" LIMIT 1;
INSERT INTO "contest_configurations" ("contest_id", "template_id", "config_json", "scoring_configuration_id", "updated_at")
  SELECT '${id}', "id", ${doc === null ? 'NULL' : `'${JSON.stringify(doc)}'::jsonb`}, '${scoringId}', now()
  FROM "contest_config_templates" WHERE "contest_type" = '${contestType}' ORDER BY "id" LIMIT 1;`;
}

const OLD_MODEL_ROWS = `
INSERT INTO "leagues" ("id", "league_code", "name", "cup_name", "updated_at") VALUES ('${LEAGUE_ID}', 'R${LEAGUE_ID.slice(0, 8).toUpperCase()}', 'Rules migration', 'Cup', now());
${(Object.keys(CONTESTS) as ContestCase[]).map((key) => contestRowsSql(key, CONTESTS[key].doc)).join('\n')}
`;

/** Runs the guards over the old rows plus one more statement's rows, rolled back whatever happens. */
async function guardsWith(statements: string[]): Promise<unknown> {
  const scratch = new PrismaClient({ datasourceUrl: scratchUrl });
  const rolledBack = new Error('rolled back');
  try {
    await scratch.$transaction(async (tx) => {
      for (const statement of statements) await tx.$executeRawUnsafe(statement);
      await tx.$executeRawUnsafe(GUARDS);
      throw rolledBack;
    });
  } catch (error) {
    return error === rolledBack ? 'passed' : error;
  } finally {
    await scratch.$disconnect();
  }
  return 'passed';
}

beforeAll(async () => {
  await setupIntegrationTests();
  await getPrisma().$executeRawUnsafe(`CREATE DATABASE "${SCRATCH_DATABASE}"`);
  scratchUrl = urlOf(SCRATCH_DATABASE);
  // Every migration before this one, in a folder of their own.
  workDir = mkdtempSync(join(tmpdir(), 'migration-2120-'));
  cpSync(join(PRISMA_DIR, 'schema.prisma'), join(workDir, 'schema.prisma'));
  for (const entry of readdirSync(join(PRISMA_DIR, 'migrations'))) {
    if (entry >= MIGRATION && entry !== 'migration_lock.toml') continue;
    cpSync(join(PRISMA_DIR, 'migrations', entry), join(workDir, 'migrations', entry), { recursive: true });
  }
  prismaCli(['migrate', 'deploy', '--schema', join(workDir, 'schema.prisma')]);
  writeFileSync(join(workDir, 'old-model-rows.sql'), OLD_MODEL_ROWS);
  prismaCli(['db', 'execute', '--url', scratchUrl, '--file', join(workDir, 'old-model-rows.sql')]);
}, 180_000);

afterAll(async () => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
  await getPrisma().$executeRawUnsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DATABASE}" WITH (FORCE)`);
  await teardownIntegrationTests();
});

describe('the contest rules tables migration\'s guards (#2120)', () => {
  /** One more contest's rows: its configuration holding `doc`. */
  const oneMore = (doc: object | null, contestType: ContestType = ContestType.TIERED): string[] => {
    const key = randomUUID();
    const scoringId = randomUUID();
    return [
      `INSERT INTO "contest_scoring_configurations" ("id", "scoring_definition", "updated_at") VALUES ('${scoringId}', 'CORRECT_PICK', now())`,
      `INSERT INTO "contests" ("id", "league_id", "name", "contest_type", "sport_league_season_id", "championship_year", "updated_at")
        SELECT '${key}', '${LEAGUE_ID}', 'Refused', '${contestType}', "id", "championship_year", now() FROM "sport_league_seasons" ORDER BY "id" LIMIT 1`,
      `INSERT INTO "contest_configurations" ("contest_id", "template_id", "config_json", "scoring_configuration_id", "updated_at")
        SELECT '${key}', "id", ${doc === null ? 'NULL' : `'${JSON.stringify(doc)}'::jsonb`}, '${scoringId}', now()
        FROM "contest_config_templates" WHERE "contest_type" = '${contestType}' ORDER BY "id" LIMIT 1`,
    ];
  };

  it('passes the seeded templates and every contest the old model allowed, stale keys included', async () => {
    await expect(guardsWith([])).resolves.toBe('passed');
  });

  it.each<[string, string[], RegExp]>([
    ['a contest configuration with no rules, rather than inventing them', oneMore(null), /contest configurations with no rules/],
    ['rules holding a key nothing knows', oneMore({ contestType: 'TIERED', picksPerTier: 1, countedScores: 1, pickCap: 3 }), /rules with unknown keys: .*pickCap/],
    ['rules naming another contest type than their contest\'s', oneMore({ contestType: 'BUDGET_PICK', rosterSize: 6, countedScores: 4 }), /rules whose contest type is not their owner's/],
    ['a budget roster past the most a roster may hold', oneMore({ contestType: 'BUDGET_PICK', rosterSize: 13, countedScores: 4 }, ContestType.BUDGET_PICK), /rules missing a setting or out of range/],
    ['tiered rules missing their counted scores', oneMore({ contestType: 'TIERED', picksPerTier: 1 }), /rules missing a setting or out of range/],
    ['a stale spread flag its scoring row does not score by', oneMore({ contestType: 'PICK_EM', mode: 'STRAIGHT_UP', againstTheSpread: true }, ContestType.PICK_EM), /stale spread or scoring keys disagree/],
  ])('stops the migration with nothing changed on %s', async (_name, statements, message) => {
    const result = await guardsWith(statements);

    expect(instanceOf(result, Error).message).toMatch(message);
  });
});

describe('the contest rules tables migration on a database with rows (#2120)', () => {
  let templatesBefore: Array<{ id: string; contest_type: ContestType; config_json: Record<string, unknown> }> = [];

  beforeAll(async () => {
    const scratch = new PrismaClient({ datasourceUrl: scratchUrl });
    try {
      templatesBefore = await scratch.$queryRawUnsafe('SELECT "id", "contest_type", "config_json" FROM "contest_config_templates"');
    } finally {
      await scratch.$disconnect();
    }
    prismaCli(['db', 'execute', '--url', scratchUrl, '--file', join(PRISMA_DIR, 'migrations', MIGRATION, 'migration.sql')]);
    // The later migration adding a column the read back selects (#2165's ranked top N), so today's client reads the rows.
    prismaCli(['db', 'execute', '--url', scratchUrl, '--file', join(PRISMA_DIR, 'migrations', RANKED_TOP_N_MIGRATION, 'migration.sql')]);
  }, 120_000);

  const byKey = ([a]: [string, unknown], [b]: [string, unknown]) => a.localeCompare(b);

  async function readBack() {
    const scratch = new PrismaClient({ datasourceUrl: scratchUrl });
    try {
      const configurations = await scratch.contestConfiguration.findMany({
        where: { contestId: { in: Object.values(contestIds) } },
        select: { contestId: true, rulesConfiguration: { include: RULES_CONFIGURATION_INCLUDE } },
      });
      const templates = await scratch.contestConfigTemplate.findMany({
        select: { id: true, contestType: true, maxEntriesPerSquad: true, rulesConfiguration: { include: RULES_CONFIGURATION_INCLUDE } },
      });
      return {
        contests: new Map(configurations.map((row) => [row.contestId, toContestRules(row.rulesConfiguration)])),
        templates,
      };
    } finally {
      await scratch.$disconnect();
    }
  }

  it.each<[ContestCase, ContestRules]>([
    ['tiered', { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 4 }],
    ['clutchCard', { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 3 }],
    ['budget', { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 }],
    ['randomDraw', { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 3, countedScores: 2 }],
    ['pickEm', { contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null }],
    ['bracket', { contestType: ContestType.BRACKET }],
    ['squares', { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }],
    ['survivorSet', { contestType: ContestType.SURVIVOR, lives: 2, reuseTeamsOnceAllUsed: false }],
  ])('carries a %s contest\'s rules over setting for setting', async (key, rules) => {
    const { contests } = await readBack();

    expect(contests.get(contestIds[key])).toEqual(rules);
  });

  it('stores a survivor\'s defaults where its rules named none: one life, teams usable again once all are used', async () => {
    const { contests } = await readBack();

    expect(contests.get(contestIds.survivorBare)).toEqual({ contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true });
  });

  it('drops the stale keys and keeps the live ones', async () => {
    const { contests } = await readBack();

    expect(contests.get(contestIds.staleKeys)).toEqual({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null });
  });

  it('gives every seeded template rules of its own contest type equal to its old document, and its entries-per-team limit as a column', async () => {
    const { templates } = await readBack();
    const before = new Map(templatesBefore.map((row) => [row.id, row.config_json]));

    expect(templates.length).toBe(templatesBefore.length);
    expect(new Set(templates.map((template) => template.rulesConfiguration.id)).size).toBe(templates.length);
    const differing = templates.filter((template) => {
      const { maxEntriesPerSquad, ...doc } = before.get(template.id) ?? {};
      const live = Object.fromEntries(Object.entries(doc).filter(([key]) => !['againstTheSpread', 'scoring', 'selectionType', 'startsAtRound', 'tiersUsed'].includes(key)));
      const stored = toContestRules(template.rulesConfiguration);
      // A survivor took its defaults; a pick'em reads no ranked top N, the column a later migration added (#2165).
      const expected = live['contestType'] === ContestType.SURVIVOR ? { lives: 1, reuseTeamsOnceAllUsed: true, ...live }
        : live['contestType'] === ContestType.PICK_EM ? { rankedTopN: null, ...live } : live;
      return template.rulesConfiguration.contestType !== template.contestType
        || JSON.stringify(Object.entries(stored).sort(byKey)) !== JSON.stringify(Object.entries(expected).sort(byKey))
        || template.maxEntriesPerSquad !== (maxEntriesPerSquad ?? null);
    });
    expect(differing.map((template) => template.id)).toEqual([]);
  });
});
