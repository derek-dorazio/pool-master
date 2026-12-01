/**
 * The selection type becomes the contest type (#2192, slice 15.d). In real Postgres, the old
 * enum type, column names and template key are put back as they were before the migration, the
 * migration's own statements run from its file, and everything is rolled back. The seeded
 * contest templates hold every contest type, so their rows show that a rename keeps each value,
 * in the column and under the key their stored rules name it by.
 * No mocks.
 */
import { expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ContestType } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { uncachedStatement } from '../../support/put-back-sql';

beforeAll(async () => {
  await setupIntegrationTests();
  await cleanupTestData();
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218035100_contest_type/migration.sql');

/** The migration's statements in order. */
function migrationStatements(): string[] {
  return readFileSync(MIGRATION, 'utf8')
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/^\s*--.*$/gm, '').trim())
    .filter((statement) => statement.length > 0);
}

/** The database as it was before the migration: the old type, columns and key name. */
const PUT_BACK = [
  'ALTER TYPE "PrismaContestType" RENAME TO "PrismaSelectionType"',
  'ALTER TABLE "contests" RENAME COLUMN "contest_type" TO "selection_type"',
  'ALTER TABLE "contest_config_templates" RENAME COLUMN "contest_type" TO "selection_type"',
  'ALTER INDEX "contest_config_templates_sport_league_id_contest_type_templ_key" RENAME TO "contest_config_templates_sport_league_id_selection_type_tem_key"',
  `UPDATE "contest_config_templates" SET "config_json" = ("config_json" - 'contestType') || jsonb_build_object('selectionType', "config_json" -> 'contestType') WHERE "config_json" ? 'contestType'`,
];

class Rollback extends Error {}

interface Migrated {
  templatesBefore: Record<string, string>;
  templatesAfter: Record<string, string>;
  columns: string[];
  enumType: string | null;
  enumLabels: string[];
  indexes: string[];
}

function byId(rows: { id: string; value: string }[]): Record<string, string> {
  return Object.fromEntries(rows.map((row) => [row.id, row.value]));
}

/** The template rows before and after the migration, and what the database calls things after it. */
async function migrate(): Promise<Migrated> {
  return getPrisma().$transaction(async (tx) => {
    for (const statement of PUT_BACK) {
      // poolmaster-allow-query-in-loop: the statements putting the old names back, in order
      await tx.$executeRawUnsafe(statement);
    }
    const before = await tx.$queryRaw<{ id: string; value: string }[]>`${uncachedStatement()} SELECT "id"::text AS "id", "selection_type"::text || ' ' || ("config_json" ->> 'selectionType') AS "value" FROM "contest_config_templates"`;
    for (const statement of migrationStatements()) {
      // poolmaster-allow-query-in-loop: the migration's own statements, in order
      await tx.$executeRawUnsafe(statement);
    }
    const after = await tx.$queryRaw<{ id: string; value: string }[]>`${uncachedStatement()} SELECT "id"::text AS "id", "contest_type"::text || ' ' || ("config_json" ->> 'contestType') AS "value" FROM "contest_config_templates"`;
    const columns = await tx.$queryRaw<{ name: string }[]>`${uncachedStatement()} SELECT table_name || '.' || column_name || ':' || udt_name AS "name" FROM information_schema.columns WHERE table_name IN ('contests', 'contest_config_templates') AND column_name IN ('selection_type', 'contest_type') ORDER BY 1`;
    const labels = await tx.$queryRaw<{ label: string }[]>`${uncachedStatement()} SELECT enumlabel AS "label" FROM pg_enum WHERE enumtypid = to_regtype('"PrismaContestType"') ORDER BY enumsortorder`;
    const enumType = await tx.$queryRaw<{ name: string | null }[]>`${uncachedStatement()} SELECT to_regtype('"PrismaSelectionType"')::text AS "name"`;
    const indexes = await tx.$queryRaw<{ name: string }[]>`${uncachedStatement()} SELECT indexname || ' ' || indexdef AS "name" FROM pg_indexes WHERE tablename = 'contest_config_templates' AND (indexdef LIKE '%contest_type%' OR indexdef LIKE '%selection_type%') ORDER BY 1`;
    const result: Migrated = {
      templatesBefore: byId(before),
      templatesAfter: byId(after),
      columns: columns.map((row) => row.name),
      enumType: enumType[0]?.name ?? null,
      enumLabels: labels.map((row) => row.label),
      indexes: indexes.map((row) => row.name),
    };
    throw new Rollback(JSON.stringify(result));
  }, { timeout: 30_000 }).catch((error: unknown) => {
    if (error instanceof Rollback) return JSON.parse(error.message) as Migrated;
    throw error;
  });
}

describe('the contest type migration', () => {
  it('renames the selection type columns, enum, template key and stored rules key to contest type, and every template keeps its value', async () => {
    const migrated = await migrate();

    // Each template's column and the type its stored rules name, as "TIERED TIERED": every type
    // the seeded templates hold. The Clutch Card (#2025) came after this migration and has none.
    const seeded = Object.values(ContestType).filter((type) => type !== ContestType.CLUTCH_CARD);
    expect(new Set(Object.values(migrated.templatesBefore))).toEqual(new Set(seeded.map((type) => `${type} ${type}`)));
    expect(migrated.templatesAfter).toEqual(migrated.templatesBefore);
    expect(migrated.columns).toEqual([
      'contest_config_templates.contest_type:PrismaContestType',
      'contests.contest_type:PrismaContestType',
    ]);
    expect(migrated.enumType).toBeNull();
    expect(migrated.enumLabels).toEqual(Object.values(ContestType));
    expect(migrated.indexes).toEqual([
      expect.stringMatching(/^contest_config_templates_one_default .*\(sport_league_id, contest_type\) WHERE is_default$/),
      expect.stringMatching(/^contest_config_templates_sport_league_id_contest_type_templ_key .*\(sport_league_id, contest_type, template_key\)$/),
    ]);
  });
});
