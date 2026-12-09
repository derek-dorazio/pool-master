/**
 * A background job run a second time writes nothing more (rules/testing-rules.md §8A *Background
 * Jobs Run Twice*).
 *
 * The runner retries a job whose try failed or was cut off, a sweep queues the same work again, and
 * two writers can each queue one. A `[run-twice]` test runs the job, then runs it again and asserts
 * the database is as the first run left it: every row of every table, the email outbox and the job
 * table included. A row the second run may rightly write (the sync run each try records, a
 * last-seen time a re-read refreshes) is named with the reason in `addsOnly` or `ignoreColumns`, so the
 * test says what a retry does write rather than skipping a table quietly.
 */
import { expect } from '@jest/globals';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { BackgroundJobStatus, type BackgroundJobType } from '@poolmaster/shared/domain';
import { PrismaBackgroundJobRepository } from '../../packages/core-api/src/adapters/prisma-background-job-repository';
import { testCurrentJobStart } from '../support/in-memory-background-jobs';
import { deliverQueuedIntegrationEmail, drainBackgroundJobs, getAppPrisma, getPrisma } from './helpers';

/** Tables no job writes and the tests' own bookkeeping, left out of every fingerprint. */
const NEVER_COMPARED = new Set(['_prisma_migrations']);

export interface RowsLeftOut {
  /**
   * Tables a second run rightly adds rows to, each with the reason, such as the sync run each try
   * records: every row there before is still there unchanged, and only new rows may appear.
   */
  addsOnly?: Readonly<Record<string, string>>;
  /** Columns a second run rightly rewrites, by table, each with the reason. */
  ignoreColumns?: Readonly<Record<string, { columns: readonly string[]; reason: string }>>;
}

/** Each table's row count and a hash of its rows (less the columns left out), by table name. */
export async function tableFingerprints(leftOut: RowsLeftOut = {}): Promise<Record<string, string>> {
  const prisma = getPrisma();
  const tables = await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name`;
  const compared = tables.map((row) => row.table_name)
    .filter((name) => !NEVER_COMPARED.has(name) && !(name in (leftOut.addsOnly ?? {})));
  const parts = compared.map((name) => {
    if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Unexpected table name ${name}`);
    const dropped = leftOut.ignoreColumns?.[name]?.columns ?? [];
    for (const column of dropped) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(column)) throw new Error(`Unexpected column name ${column}`);
    const row = dropped.reduce((json, column) => `(${json} - '${column}')`, 'to_jsonb(t)');
    return `SELECT '${name}' AS name, count(*)::text || ':' || md5(coalesce(string_agg(${row}::text, '|' ORDER BY ${row}::text), '')) AS print FROM "${name}" t`;
  });
  const rows = await prisma.$queryRawUnsafe<{ name: string; print: string }[]>(parts.join('\nUNION ALL\n'));
  return Object.fromEntries(rows.map((row) => [row.name, row.print]));
}

/** Every row of `tables`, as JSON text, by table name: read only to say what a second run changed. */
async function tableRows(tables: readonly string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  for (const name of tables) {
    // poolmaster-allow-query-in-loop: a failure report reads each changed table once
    const rows = await getPrisma().$queryRawUnsafe<{ row: string }[]>(`SELECT to_jsonb(t)::text AS row FROM "${name}" t`);
    out.set(name, new Set(rows.map((row) => row.row)));
  }
  return out;
}

/**
 * Runs `second` and asserts it wrote nothing: every table compared reads as it did before. Answers
 * what `second` answered, for the test to check its result too.
 */
export async function expectSecondRunWritesNothing<Result>(second: () => Promise<Result>, leftOut: RowsLeftOut = {}): Promise<Result> {
  const before = await tableFingerprints(leftOut);
  const beforeRows = await tableRows(Object.keys(before));
  const addsOnly = Object.keys(leftOut.addsOnly ?? {});
  const keptBefore = await tableRows(addsOnly);
  const result = await second();
  const keptAfter = await tableRows(addsOnly);
  for (const name of addsOnly) {
    const lost = [...(keptBefore.get(name) ?? [])].filter((row) => keptAfter.get(name)?.has(row) !== true);
    expect({ table: name, changedOrRemoved: lost }).toEqual({ table: name, changedOrRemoved: [] });
  }
  const after = await tableFingerprints(leftOut);
  const changed = Object.keys({ ...before, ...after }).filter((name) => before[name] !== after[name]);
  if (changed.length > 0) {
    const afterRows = await tableRows(changed);
    const report = changed.map((name) => {
      const gone = [...(beforeRows.get(name) ?? [])].filter((row) => afterRows.get(name)?.has(row) !== true);
      const added = [...(afterRows.get(name) ?? [])].filter((row) => beforeRows.get(name)?.has(row) !== true);
      return `${name}:\n  before: ${gone.join('\n          ')}\n  after:  ${added.join('\n          ')}`;
    });
    expect(report).toEqual([]);
  }
  return result;
}

/** Each try of a sync job records a sync run of its own: the rows such a job's second run rightly adds. */
export const SYNC_RUN_PER_TRY = { provider_sync_runs: 'each try records a sync run of its own' } as const;

/** A re-read stamps when the feed last listed each row: the one column a second read rightly moves. */
export const LAST_LISTED = { columns: ['last_seen_at', 'updated_at'], reason: 'a re-read stamps when the feed last listed each row' } as const;

/** A finding raised again is seen again: its count and last-seen time move, and nothing else. */
export const FINDING_SEEN_AGAIN = {
  provider_sync_findings: { columns: ['seen_count', 'last_seen_at', 'updated_at'], reason: 'a finding raised again counts one more sighting' },
} as const;


/**
 * Queues each job of `type` that `where` names and that already succeeded once more, as a second
 * writer or a sweep would, runs it on the app's job runner, and asserts the second run wrote
 * nothing: every table reads as before, and the job table holds only the copies besides what it
 * held. Every copy, and every job it queued, must end SUCCEEDED or discarded: a run that throws or
 * waits rolls back and would otherwise pass. Answers the copies as they ended (a discarded job's
 * row is gone).
 */
export async function expectJobQueuedAgainWritesNothing(
  type: BackgroundJobType,
  where: Prisma.BackgroundJobWhereInput,
  leftOut: RowsLeftOut & {
    /** Job types the second run rightly queues again, each with the reason; they run too, and must write nothing either. */
    mayQueue?: Partial<Record<BackgroundJobType, string>>;
  } = {},
): Promise<Array<{ id: string; status: string; result: Prisma.JsonValue }>> {
  const prisma = getPrisma();
  await drainBackgroundJobs();
  // The first run's emails reach the sink before the tables are read, so the send is not taken for a second write.
  await deliverQueuedIntegrationEmail();
  const done = await prisma.backgroundJob.findMany({ where: { ...where, type, status: BackgroundJobStatus.SUCCEEDED }, orderBy: { createdAt: 'asc' } });
  expect(done.length).toBeGreaterThan(0);
  const withoutJobs = { ...leftOut, addsOnly: { ...leftOut.addsOnly, background_jobs: 'the copies are added; every other row added is checked below' } };
  const jobsBefore = await tableRows(['background_jobs']);
  const copyIds: string[] = [];
  const jobs = new PrismaBackgroundJobRepository(getAppPrisma());
  await expectSecondRunWritesNothing(async () => {
    for (const job of done) {
      // poolmaster-allow-query-in-loop: one copy per job the first run left
      const copy = await jobs.enqueueReturning({
        type: job.type,
        payload: job.payload,
        start: testCurrentJobStart(),
        runAt: new Date(Date.now() - 1_000),
        ...(job.sportEventId !== null && { sportEventId: job.sportEventId }),
        ...(job.sportLeagueId !== null && { sportLeagueId: job.sportLeagueId }),
        ...(job.providerId !== null && { providerId: job.providerId }),
      });
      copyIds.push(copy.id);
    }
    await drainBackgroundJobs();
    // A job the run rightly queued for later (mayQueue) is brought forward and run now, so it is checked too.
    const mayQueue = Object.keys(leftOut.mayQueue ?? {}) as BackgroundJobType[];
    if (mayQueue.length > 0) {
      await prisma.backgroundJob.updateMany({ where: { type: { in: mayQueue }, status: BackgroundJobStatus.QUEUED, runAt: { gt: new Date() } }, data: { runAt: new Date() } });
      await drainBackgroundJobs();
    }
    await deliverQueuedIntegrationEmail();
  }, withoutJobs);
  const jobsAfter = await tableRows(['background_jobs']);
  const lost = [...(jobsBefore.get('background_jobs') ?? [])].filter((row) => jobsAfter.get('background_jobs')?.has(row) !== true);
  const idsBefore = new Set([...(jobsBefore.get('background_jobs') ?? [])].map((row) => z.object({ id: z.string() }).parse(JSON.parse(row)).id));
  const added = [...(jobsAfter.get('background_jobs') ?? [])]
    .map((row) => z.object({ id: z.string(), type: z.string() }).parse(JSON.parse(row)))
    .filter((row) => !idsBefore.has(row.id));
  const queuedAgain = added.filter((row) => !copyIds.includes(row.id) && !(row.type in (leftOut.mayQueue ?? {})));
  expect({ changedOrRemoved: lost, addedBesidesTheCopies: queuedAgain.map((row) => row.type) })
    .toEqual({ changedOrRemoved: [], addedBesidesTheCopies: [] });
  // A second run that throws or waits rolls back and so writes nothing too: every copy, and every job
  // it rightly queued, must have succeeded or been discarded (its row gone) for the run to count.
  const ran = await prisma.backgroundJob.findMany({
    where: { id: { in: [...copyIds, ...added.map((row) => row.id)] } },
    select: { type: true, status: true, lastError: true },
  });
  expect(ran.filter((job) => job.status !== BackgroundJobStatus.SUCCEEDED)).toEqual([]);
  return prisma.backgroundJob.findMany({ where: { id: { in: copyIds } }, select: { id: true, status: true, result: true } });
}
