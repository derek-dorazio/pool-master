/**
 * The account flag `is_active` becomes `status` (#2415), in real Postgres. The column is put back
 * as it was before, users are set as the old flag held them, the migration's own statements run
 * from its file, and everything is rolled back. No mocks.
 */
import { expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTestData, createTestUser, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { expectDefined } from '../../support/expect-defined';
import { uncachedStatement } from '../../support/put-back-sql';

beforeAll(async () => {
  await setupIntegrationTests();
  await cleanupTestData();
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218044900_user_status/migration.sql');

/** The migration's statements in order. */
function migrationStatements(): string[] {
  return readFileSync(MIGRATION, 'utf8')
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/^\s*--.*$/gm, '').trim())
    .filter((statement) => statement.length > 0);
}

/** The users table as it was before the migration. */
const PUT_BACK = [
  'DROP INDEX "users_is_root_admin_status_idx"',
  'ALTER TABLE "users" DROP COLUMN "status"',
  'DROP TYPE "UserStatus"',
  'ALTER TABLE "users" ADD COLUMN "is_active" BOOLEAN NOT NULL DEFAULT true',
  'CREATE INDEX "users_is_root_admin_is_active_idx" ON "users"("is_root_admin", "is_active")',
];

class Rollback extends Error {}

/** One user per old flag, migrated and rolled back; their statuses in the same order. */
async function migrate(oldFlags: readonly boolean[]): Promise<string[]> {
  const prisma = getPrisma();
  const users = await Promise.all(oldFlags.map(() => createTestUser()));
  const ids = users.map((user) => user.user.id);

  return prisma.$transaction(async (tx) => {
    for (const statement of PUT_BACK) {
      // poolmaster-allow-query-in-loop: the statements putting the old column back, in order
      await tx.$executeRawUnsafe(statement);
    }
    for (const [index, isActive] of oldFlags.entries()) {
      // poolmaster-allow-query-in-loop: a few fixture users, set as the old flag held them
      await tx.$executeRaw`${uncachedStatement()} UPDATE "users" SET "is_active" = ${isActive} WHERE "id" = ${ids[index]}::uuid`;
    }
    for (const statement of migrationStatements()) {
      // poolmaster-allow-query-in-loop: the migration's own statements, in order
      await tx.$executeRawUnsafe(statement);
    }
    const migrated = await tx.$queryRaw<{ id: string; status: string }[]>`${uncachedStatement()} SELECT "id"::text AS "id", "status"::text AS "status" FROM "users" WHERE "id" = ANY(${ids}::uuid[])`;
    throw new Rollback(JSON.stringify(ids.map((id) => expectDefined(migrated.find((row) => row.id === id)).status)));
  }, { timeout: 30_000 }).catch((error: unknown) => {
    if (error instanceof Rollback) return JSON.parse(error.message) as string[];
    throw error;
  });
}

describe('the user status migration', () => {
  it('makes an account whose flag was off INACTIVE and every other account ACTIVE, suspending no one', async () => {
    const statuses = await migrate([true, false, true]);

    expect(statuses).toEqual(['ACTIVE', 'INACTIVE', 'ACTIVE']);
  });
});
