/**
 * #3034 — the jobs the migrations leave queued, read on a database the migrations alone built
 * (`migrated-database.ts`), each parsed with the payload schema the runner parses it with when it
 * claims it. A migration that queues a bad payload or a job type the runner no longer knows, or a
 * change that drops a payload arm or field an earlier migration's rows still carry, fails here in
 * its own PR instead of in a fresh environment's first runs.
 *
 * Zero queued rows is the expected state today: `drop_status_refresh_jobs` (#3119) deleted the
 * last type a migration queued on a fresh database, and the backfills (`lock_times_backfill`)
 * queue only from rows a fresh database does not have. Those data-dependent rows are out of this
 * test's reach (`rules/model-change-rules.md`, *A migration that queues a job*).
 *
 * Reads only: nothing here writes to the migrated database.
 */
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { BackgroundJobStatus } from '@poolmaster/shared/domain';
import { BACKGROUND_JOB_PAYLOADS } from '../../../packages/core-api/src/modules/background-jobs';
import { migratedDatabaseUrl, testDatabaseUrl } from '../migrated-database';

const MIGRATIONS = path.resolve(__dirname, '../../../packages/core-api/prisma/migrations');

describe('Jobs the migrations leave queued', () => {
  const url = migratedDatabaseUrl(testDatabaseUrl());
  const migrated = new PrismaClient({ datasourceUrl: url });

  afterAll(async () => {
    // A template copy fails while any connection to its source is open.
    await migrated.$disconnect();
  });

  it('reads the database every migration was applied to, so a wrong connection cannot pass the check below by finding no jobs', async () => {
    const [{ name }] = await migrated.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    const [{ applied }] = await migrated.$queryRaw<Array<{ applied: number }>>`
      SELECT count(*)::int AS applied FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    const migrations = readdirSync(MIGRATIONS).filter((entry) => statSync(path.join(MIGRATIONS, entry)).isDirectory());

    expect(name).toBe(new URL(url).pathname.slice(1));
    expect(applied).toBe(migrations.length);
  });

  it('every job a migration leaves queued is of a type the runner knows and parses with that type\'s payload schema, so a fresh database runs them', async () => {
    // Read as text, not through the job repository: Prisma cannot read a row whose type its enum
    // lacks (a value only a migration added), and that row is one of the two this names.
    const queued = await migrated.$queryRaw<Array<{ id: string; type: string; payload: unknown }>>`
      SELECT id::text AS id, type::text AS type, payload FROM "background_jobs"
      WHERE status::text = ${BackgroundJobStatus.QUEUED}
      ORDER BY type, id`;
    const schemas: Readonly<Record<string, (typeof BACKGROUND_JOB_PAYLOADS)[keyof typeof BACKGROUND_JOB_PAYLOADS] | undefined>> = BACKGROUND_JOB_PAYLOADS;
    const refused = queued.flatMap((job) => {
      const schema = schemas[job.type];
      if (schema === undefined) return [`${job.type} ${job.id}: no payload schema for this job type`];
      const parsed = schema.safeParse(job.payload);
      return parsed.success ? [] : [`${job.type} ${job.id}: ${parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')}`];
    });

    expect(refused).toEqual([]);
  });
});
