/**
 * An in-memory ProviderSyncRunRepository (#1441) whose `createWithJob` writes the runs and their
 * job together into an in-memory job table, or neither when building the job throws. Each method
 * is a jest mock, so a test can also see that nothing was written. The Prisma adapter is tested
 * against Postgres in background-jobs.integration.
 */

import { randomUUID } from 'node:crypto';
import type { ProviderSyncRunRepository } from '@poolmaster/shared/db';
import { ProviderSyncRunOutcomeCode, ProviderSyncRunStatus, type ProviderSyncRun } from '@poolmaster/shared/domain';
import { mockFn } from './mock-fn';
import { unexercised } from './unexercised';
import { inMemoryBackgroundJobs, type InMemoryBackgroundJobs } from './in-memory-background-jobs';
import { TEST_PROVIDER_ROWS } from './balldontlie-provider-rows';
import type { SeededSyncRun } from './sync-run-fixtures';

export type InMemorySyncRuns = jest.Mocked<ProviderSyncRunRepository> & {
  /** Every run, in the order written. */
  rows: ProviderSyncRun[];
  /** The job table `createWithJob` writes to. */
  jobs: InMemoryBackgroundJobs;
  /** Writes a run in any status, as a test's setup, without going through `create` or `update`. */
  seed(input: SeededSyncRun): Promise<ProviderSyncRun>;
};

export function inMemorySyncRuns(jobs: InMemoryBackgroundJobs = inMemoryBackgroundJobs()): InMemorySyncRuns {
  const rows: ProviderSyncRun[] = [];
  // A run is keyed to its Provider row by code (#2040); with no event or league table its eventId
  // and sport (read through its sport league, #2042) stay null.
  const toRun = ({ providerCode, ...input }: SeededSyncRun): ProviderSyncRun => ({
    id: randomUUID(),
    ...input,
    providerId: TEST_PROVIDER_ROWS[providerCode].id,
    providerCode,
    providerName: TEST_PROVIDER_ROWS[providerCode].name,
    sport: null,
    eventId: null,
    createdAt: input.createdAt ?? new Date(),
  });
  return {
    rows,
    jobs,
    seed: (input) => {
      const run = toRun(input);
      rows.push(run);
      return Promise.resolve({ ...run });
    },
    create: mockFn<ProviderSyncRunRepository['create']>((input) => {
      const run = toRun(input);
      rows.push(run);
      return Promise.resolve({ ...run });
    }),
    createWithJob: mockFn<ProviderSyncRunRepository['createWithJob']>(async (inputs, job) => {
      const runs = inputs.map(toRun);
      const request = job(runs.map((run) => ({ ...run })));
      rows.push(...runs);
      await jobs.enqueueAll([request]);
      return runs.map((run) => ({ ...run }));
    }),
    move: mockFn<ProviderSyncRunRepository['move']>((id, update) => {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) return Promise.reject(new Error(`No sync run ${id}`));
      // Guarded as the adapter is: a run no longer in a status the move starts from is left alone.
      if (!(update.move.from as readonly string[]).includes(row.status)) return Promise.resolve(false);
      Object.assign(row, {
        status: update.move.to,
        outcomeCode: update.outcomeCode,
        errorMessage: update.errorMessage,
        stats: update.stats,
        changedCount: update.changedCount,
        errorCount: update.errorCount,
        ...(update.startedAt !== undefined && { startedAt: update.startedAt }),
        ...(update.completedAt !== undefined && { completedAt: update.completedAt }),
        ...(update.backgroundJobId !== undefined && { backgroundJobId: update.backgroundJobId }),
      });
      return Promise.resolve(true);
    }),
    failInterrupted: mockFn<ProviderSyncRunRepository['failInterrupted']>((ids, failure) => {
      const failed = rows.filter((row) => ids.includes(row.id) && (row.status === ProviderSyncRunStatus.SUBMITTED || row.status === ProviderSyncRunStatus.IN_PROGRESS));
      for (const row of failed) {
        Object.assign(row, {
          status: ProviderSyncRunStatus.FAILED,
          completedAt: failure.completedAt,
          outcomeCode: ProviderSyncRunOutcomeCode.INTERRUPTED,
          errorMessage: failure.errorMessage,
          changedCount: null,
          errorCount: 1,
        });
      }
      return Promise.resolve(failed.map((row) => row.id));
    }),
    findById: mockFn<ProviderSyncRunRepository['findById']>((id) => {
      const row = rows.find((candidate) => candidate.id === id);
      return Promise.resolve(row ? { ...row, details: {} } : null);
    }),
    findScoresLastChanged: mockFn<ProviderSyncRunRepository['findScoresLastChanged']>(unexercised('ProviderSyncRunRepository.findScoresLastChanged')),
    findLatestOfLeague: mockFn<ProviderSyncRunRepository['findLatestOfLeague']>(unexercised('ProviderSyncRunRepository.findLatestOfLeague')),
    findLatestOfEvents: mockFn<ProviderSyncRunRepository['findLatestOfEvents']>(unexercised('ProviderSyncRunRepository.findLatestOfEvents')),
    findManyByIds: mockFn<ProviderSyncRunRepository['findManyByIds']>((ids) =>
      Promise.resolve(rows.filter((row) => ids.includes(row.id)).map((run) => ({ ...run })))),
    findSubmittedOfJob: mockFn<ProviderSyncRunRepository['findSubmittedOfJob']>((jobId, kind) => {
      const row = rows.find((candidate) => candidate.backgroundJobId === jobId && candidate.kind === kind && candidate.status === ProviderSyncRunStatus.SUBMITTED);
      return Promise.resolve(row ? { ...row } : null);
    }),
    findInProgressOfJob: mockFn<ProviderSyncRunRepository['findInProgressOfJob']>((jobId) =>
      Promise.resolve(rows.filter((row) => row.backgroundJobId === jobId && row.status === ProviderSyncRunStatus.IN_PROGRESS).map((run) => ({ ...run })))),
    findByBackgroundJobIds: mockFn<ProviderSyncRunRepository['findByBackgroundJobIds']>((jobIds) =>
      Promise.resolve(rows.filter((row) => row.backgroundJobId !== null && jobIds.includes(row.backgroundJobId)).map((run) => ({ ...run })))),
    clearDetailsBatchSubmittedBefore: mockFn<ProviderSyncRunRepository['clearDetailsBatchSubmittedBefore']>(() => Promise.resolve(0)),
    deleteBatchSubmittedBefore: mockFn<ProviderSyncRunRepository['deleteBatchSubmittedBefore']>(() => Promise.resolve(0)),
    countFinishedByProvider: mockFn<ProviderSyncRunRepository['countFinishedByProvider']>((since) => {
      const counts = new Map<string, { providerId: string; finished: number; failed: number }>();
      for (const run of rows) {
        if (run.createdAt < since || (run.status !== ProviderSyncRunStatus.COMPLETED && run.status !== ProviderSyncRunStatus.FAILED)) continue;
        const entry = counts.get(run.providerId) ?? { providerId: run.providerId, finished: 0, failed: 0 };
        entry.finished += 1;
        if (run.status === ProviderSyncRunStatus.FAILED) entry.failed += 1;
        counts.set(run.providerId, entry);
      }
      return Promise.resolve([...counts.values()]);
    }),
  };
}
