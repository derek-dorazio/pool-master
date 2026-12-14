/**
 * #3148 — the migration that caps an account's email at 254 characters, against real Postgres. A
 * scratch database gets every migration before it and an account whose email is longer; the
 * migration must stop and say so rather than cut the address short. Once that address is fixed,
 * the migration runs and the column refuses a longer one. No mocks.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

const PRISMA_DIR = join(__dirname, '../../../packages/core-api/prisma');
const CORE_API_DIR = join(__dirname, '../../../packages/core-api');
const MIGRATION = '20271219010500_user_email_max_length';
const SCRATCH_DATABASE = `poolmaster_migration_${randomUUID().slice(0, 8)}_test`;

const USER_ID = randomUUID();
/** An address of the given length at example.test. */
const emailOfLength = (length: number) => `${'a'.repeat(length - '@example.test'.length)}@example.test`;
const TOO_LONG = emailOfLength(255);

let workDir = '';
let scratchUrl = '';

/** The test database's URL naming another database on the same server. */
function urlOf(database: string): string {
  const url = new URL(process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/poolmaster_test');
  url.pathname = `/${database}`;
  return url.toString();
}

/** Runs the Prisma CLI on the scratch database and answers its exit status and output. */
function prismaCli(args: string[]): { status: number | null; output: string } {
  const run = spawnSync('npx', ['prisma', ...args], { cwd: CORE_API_DIR, env: { ...process.env, DATABASE_URL: scratchUrl }, encoding: 'utf8' });
  return { status: run.status, output: `${run.stdout}\n${run.stderr}` };
}

function mustRun(args: string[]): void {
  const run = prismaCli(args);
  if (run.status !== 0) throw new Error(`prisma ${args.join(' ')} failed:\n${run.output}`);
}

const migrationFile = () => join(PRISMA_DIR, 'migrations', MIGRATION, 'migration.sql');

beforeAll(async () => {
  await setupIntegrationTests();
  await getPrisma().$executeRawUnsafe(`CREATE DATABASE "${SCRATCH_DATABASE}"`);
  scratchUrl = urlOf(SCRATCH_DATABASE);
  // Every migration before this one, in a folder of their own.
  workDir = mkdtempSync(join(tmpdir(), 'migration-3148-'));
  cpSync(join(PRISMA_DIR, 'schema.prisma'), join(workDir, 'schema.prisma'));
  for (const entry of readdirSync(join(PRISMA_DIR, 'migrations'))) {
    if (entry >= MIGRATION && entry !== 'migration_lock.toml') continue;
    cpSync(join(PRISMA_DIR, 'migrations', entry), join(workDir, 'migrations', entry), { recursive: true });
  }
  mustRun(['migrate', 'deploy', '--schema', join(workDir, 'schema.prisma')]);
  writeFileSync(join(workDir, 'long-email.sql'), `
INSERT INTO "users" ("id", "email", "username", "first_name", "last_name", "updated_at")
  VALUES ('${USER_ID}', '${TOO_LONG}', 'long-${USER_ID.slice(0, 8)}', 'Long', 'Address', now());`);
  mustRun(['db', 'execute', '--url', scratchUrl, '--file', join(workDir, 'long-email.sql')]);
}, 180_000);

afterAll(async () => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
  await getPrisma().$executeRawUnsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DATABASE}" WITH (FORCE)`);
  await teardownIntegrationTests();
});

describe('the user email length migration (#3148)', () => {
  it('stops and names the accounts whose email is longer than 254 characters, leaving the address whole, then caps the column once they are fixed', async () => {
    const refused = prismaCli(['db', 'execute', '--url', scratchUrl, '--file', migrationFile()]);
    expect(refused.status).not.toBe(0);
    expect(refused.output).toContain('1 account(s) have an email longer than 254 characters');

    // A client per side of the migration: Postgres refuses a cached plan whose column type changed.
    const before = new PrismaClient({ datasourceUrl: scratchUrl });
    try {
      await expect(before.$queryRawUnsafe(`SELECT "email" FROM "users" WHERE "id" = '${USER_ID}'`)).resolves.toEqual([{ email: TOO_LONG }]);
      await before.$executeRawUnsafe(`UPDATE "users" SET "email" = '${emailOfLength(254)}' WHERE "id" = '${USER_ID}'`);
    } finally {
      await before.$disconnect();
    }

    mustRun(['db', 'execute', '--url', scratchUrl, '--file', migrationFile()]);

    const after = new PrismaClient({ datasourceUrl: scratchUrl });
    try {
      await expect(after.$queryRawUnsafe(`SELECT "email" FROM "users" WHERE "id" = '${USER_ID}'`)).resolves.toEqual([{ email: emailOfLength(254) }]);
      await expect(after.$executeRawUnsafe(`UPDATE "users" SET "email" = '${TOO_LONG}' WHERE "id" = '${USER_ID}'`)).rejects.toThrow(/too long/);
    } finally {
      await after.$disconnect();
    }
  });
});
