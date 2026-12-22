/**
 * #3034 — a database the migrations built and nothing else touched: the schema, and only the rows
 * the migrations themselves wrote (reference data, and the jobs some of them queue).
 *
 * The test database cannot show those rows: the lane migrates it once and keeps it between runs,
 * and every file cleans what it finds, so the jobs a migration queued are drained long before
 * anything could read them. This one is built by `prisma migrate deploy` alone, the same as a fresh
 * environment's first deploy.
 *
 * READ-ONLY. Two things may connect here, and nothing else:
 * - `index-plan-database.ts`, as the template its plan database is copied from
 *   (`CREATE DATABASE ... TEMPLATE`), so the migrations run once per build, not once per database;
 * - `migration-queued-jobs.integration.ts`, which reads the queued jobs and writes nothing.
 * A template copy fails while any connection to its source is open, which keeps the first honest;
 * the test disconnects before it ends.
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

/** A Postgres identifier, quoted. */
export const quoteIdentifier = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** The test database's URL, which the lane is given. */
export function testDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required to build the integration lane\'s scratch databases.');
  return url;
}

/** A scratch database's URL: the test database's, with `suffix` after its name. */
export function scratchDatabaseUrl(testUrl: string, suffix: string): string {
  const url = new URL(testUrl);
  url.pathname = `${url.pathname}${suffix}`;
  return url.toString();
}

/** The migrated database's URL: the test database's, with `_migrated` after its name. */
export function migratedDatabaseUrl(testUrl: string): string {
  return scratchDatabaseUrl(testUrl, '_migrated');
}

/** Changes when a migration or `file` does: what a kept database was built from. */
export function migrationsKey(label: string, file: string): string {
  const hash = createHash('sha256').update(readFileSync(file));
  for (const name of readdirSync(MIGRATIONS).sort()) {
    hash.update(name);
    try {
      hash.update(readFileSync(path.join(MIGRATIONS, name, 'migration.sql')));
    } catch {
      // migration_lock.toml and other files that are not a migration.
    }
  }
  return `${label} ${hash.digest('hex').slice(0, 16)}`;
}

/**
 * Makes the database `url` names, unless the one there carries `key`: drops it and creates it
 * empty, or as a copy of `template`. Answers whether it was made, so the caller fills it and then
 * marks it with `markDatabase`; a build that failed part way carries no key and is made again.
 */
export async function remakeDatabase(url: string, key: string, template?: string): Promise<boolean> {
  const name = new URL(url).pathname.slice(1);
  const admin = new PrismaClient({ datasourceUrl: testDatabaseUrl() });
  try {
    const kept = await admin.$queryRawUnsafe<Array<{ comment: string | null }>>(
      'SELECT shobj_description(oid, \'pg_database\') AS comment FROM pg_database WHERE datname = $1', name);
    if (kept.at(0)?.comment === key) return false;
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${quoteIdentifier(name)} WITH (FORCE)`);
    const from = template === undefined ? '' : ` TEMPLATE ${quoteIdentifier(new URL(template).pathname.slice(1))}`;
    await admin.$executeRawUnsafe(`CREATE DATABASE ${quoteIdentifier(name)}${from}`);
    return true;
  } finally {
    await admin.$disconnect();
  }
}

/** Marks a built database with the key it was built for: written last. */
export async function markDatabase(client: PrismaClient, url: string, key: string): Promise<void> {
  await client.$executeRawUnsafe(`COMMENT ON DATABASE ${quoteIdentifier(new URL(url).pathname.slice(1))} IS '${key}'`);
}

/** This database's key: a plan database copied from it carries it in its own. */
export function migratedDatabaseKey(): string {
  return migrationsKey('migrated', __filename);
}

/**
 * Builds the migrated database, or keeps the one already there when it was built from the same
 * migrations and this same file.
 */
export async function prepareMigratedDatabase(): Promise<void> {
  const url = migratedDatabaseUrl(testDatabaseUrl());
  const key = migratedDatabaseKey();
  if (!(await remakeDatabase(url, key))) return;
  execFileSync('npx', ['prisma', 'migrate', 'deploy', `--schema=${SCHEMA}`], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: url },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const migrated = new PrismaClient({ datasourceUrl: url });
  try {
    await markDatabase(migrated, url, key);
  } finally {
    await migrated.$disconnect();
  }
}
