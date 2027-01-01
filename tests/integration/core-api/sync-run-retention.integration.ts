/**
 * #1174 — the nightly cleanup's sync-run steps against Postgres: a run's detailed diagnostics are
 * cleared 30 days after submission, and the run itself is deleted a year after it.
 */
import { syncRunOutcome } from '../../support/sync-run-payload';
import { SCHEDULED_SCORES_RUN, seedSyncRun } from '../../support/sync-run-fixtures';
import { Prisma } from '@prisma/client';
import { ProviderCode, ProviderSyncRunStatus, SYNC_RUN_COMPLETE, SYNC_RUN_COMPLETE_WITH_ITEM_ERRORS, SYNC_RUN_DEFER, SYNC_RUN_FAIL, SYNC_RUN_START } from '@poolmaster/shared/domain';
import {
  SyncRunDetailsRetention,
  SyncRunRetention,
} from '../../../packages/core-api/src/modules/ingestion/persistence/sync-run-retention';
import { z } from 'zod';
import { NightlyCleanupScheduler, type NightlyCleanupStep } from '../../../packages/core-api/src/core/nightly-cleanup';
import { fakeLogger, loggedEntries } from '../../support/fake-logger';
import { heldHere } from '../../support/job-locks';
import { cleanupTestData, eachCallAsWriteRoute, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { TEST_TUNING } from '../../support/system-config';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const NOW = new Date('2026-10-29T08:00:00.000Z');
const DAY_MS = 24 * 60 * 60_000;
const DETAILS = { jobPayload: { recordsProcessed: 3 } };

function daysAgo(days: number): Date {
  return new Date(NOW.getTime() - days * DAY_MS);
}

/** The nightly clean-up's summary line: each step's count, and the steps that failed. */
const CleanupSummarySchema = z.object({ deleted: z.record(z.string(), z.number()), failed: z.array(z.string()) });

/**
 * One night's run of `step` through its starter, the nightly clean-up, whose batches each commit
 * alone (#3697); answers the rows it purged, as the run's summary line logs them.
 */
async function purgedByNightlyCleanup(step: NightlyCleanupStep): Promise<number> {
  const logger = fakeLogger();
  await new NightlyCleanupScheduler({ tickMs: TEST_TUNING.checkEvery.housekeepingMs, steps: [step], jobLock: heldHere(), logger, now: () => NOW }).run(NOW);
  const summary = loggedEntries(logger.info).find((entry) => entry.action === 'nightlyCleanup.completed');
  const { deleted, failed } = CleanupSummarySchema.parse(summary?.data);
  expect(failed).toEqual([]);
  return deleted[step.name] ?? 0;
}

/** Each seeded run's label, by its id. */
const labelOfRun = new Map<string, string>();

async function seedRun(label: string, createdAt: Date, details: object | null = DETAILS) {
  // A run is created and finished by its job's marks, each in a unit of its own (#3697).
  const repo = eachCallAsWriteRoute(integrationOwners().ingestion.providerSyncRuns, ['create', 'move']);
  const run = await seedSyncRun(repo, {
    ...SCHEDULED_SCORES_RUN,
    providerCode: ProviderCode.BALLDONTLIE,
    status: details ? ProviderSyncRunStatus.IN_PROGRESS : ProviderSyncRunStatus.COMPLETED,
    startedAt: null,
    completedAt: null,
    ...syncRunOutcome(),
    createdAt,
  });
  labelOfRun.set(run.id, label);
  if (details) {
    await expect(repo.move(run.id, { move: SYNC_RUN_COMPLETE, ...syncRunOutcome(), details: { ...details } })).resolves.toBe(true);
  }
  return run.id;
}

async function detailsByLabel(): Promise<Record<string, { details: Prisma.JsonValue }>> {
  const rows = await getPrisma().providerSyncRun.findMany({ select: { id: true, detailsJson: true } });
  const byLabel: Record<string, { details: Prisma.JsonValue }> = {};
  // A run kept by retention keeps its id, which names its label.
  for (const row of rows) byLabel[labelOfRun.get(row.id) ?? row.id] = { details: row.detailsJson };
  return byLabel;
}

describe('sync-run details retention (#1174)', () => {
  it('[leaves-others] PrismaProviderSyncRunRepository.clearDetailsBatchSubmittedBefore clears the details of runs submitted more than 30 days ago and keeps the runs, and keeps newer runs\' details', async () => {
    await seedRun('submitted-31-days-ago', daysAgo(31));
    await seedRun('submitted-36-days-ago', daysAgo(36));
    await seedRun('submitted-29-days-ago', daysAgo(29));

    const cleared = await purgedByNightlyCleanup(new SyncRunDetailsRetention(integrationOwners().ingestion.providerSyncRuns, TEST_TUNING.kept.operatorRowsDays, TEST_TUNING.size.deleteBatch));

    expect(cleared).toBe(2);
    expect(await detailsByLabel()).toEqual({
      'submitted-31-days-ago': { details: null },
      'submitted-36-days-ago': { details: null },
      'submitted-29-days-ago': { details: DETAILS },
    });
  });

  it('still clears runs long past 30 days, so a missed night or a backfilled run is not left holding details', async () => {
    await seedRun('submitted-60-days-ago', daysAgo(60));

    const cleared = await purgedByNightlyCleanup(new SyncRunDetailsRetention(integrationOwners().ingestion.providerSyncRuns, TEST_TUNING.kept.operatorRowsDays, TEST_TUNING.size.deleteBatch));

    expect(cleared).toBe(1);
    expect(await detailsByLabel()).toEqual({
      'submitted-60-days-ago': { details: null },
    });
  });

  it('counts only the runs it cleared, not ones that had no details left', async () => {
    await seedRun('already-cleared', daysAgo(32), null);
    await seedRun('still-holding-details', daysAgo(32));

    const repo = integrationOwners().ingestion.providerSyncRuns;
    await expect(purgedByNightlyCleanup(new SyncRunDetailsRetention(repo, TEST_TUNING.kept.operatorRowsDays, TEST_TUNING.size.deleteBatch))).resolves.toBe(1);
    await expect(purgedByNightlyCleanup(new SyncRunDetailsRetention(repo, TEST_TUNING.kept.operatorRowsDays, TEST_TUNING.size.deleteBatch))).resolves.toBe(0);
  });

  it('clears in bounded batches until a batch comes back short', async () => {
    for (let index = 0; index < 5; index += 1) {
      await seedRun(`batched-${index}`, daysAgo(31 + index / 10));
    }
    const repo = eachCallAsWriteRoute(integrationOwners().ingestion.providerSyncRuns, ['clearDetailsBatchSubmittedBefore']);

    expect(await repo.clearDetailsBatchSubmittedBefore(daysAgo(30), 2)).toBe(2);
    expect(await repo.clearDetailsBatchSubmittedBefore(daysAgo(30), 2)).toBe(2);
    expect(await repo.clearDetailsBatchSubmittedBefore(daysAgo(30), 2)).toBe(1);
    expect(await getPrisma().providerSyncRun.count({ where: { detailsJson: { not: Prisma.DbNull } } })).toBe(0);
  });
});

describe('sync-run retention (#1174)', () => {
  it('[leaves-others] PrismaProviderSyncRunRepository.deleteBatchSubmittedBefore deletes runs submitted more than a year ago and keeps newer ones', async () => {
    await seedRun('submitted-13-months-ago', new Date('2025-09-29T08:00:00.000Z'), null);
    await seedRun('submitted-a-year-and-a-day-ago', new Date('2025-10-28T08:00:00.000Z'), null);
    await seedRun('submitted-11-months-ago', new Date('2025-11-29T08:00:00.000Z'), null);

    const deleted = await purgedByNightlyCleanup(new SyncRunRetention(integrationOwners().ingestion.providerSyncRuns, TEST_TUNING.kept.syncRunMonths, TEST_TUNING.size.deleteBatch));

    expect(deleted).toBe(2);
    expect(Object.keys(await detailsByLabel())).toEqual(['submitted-11-months-ago']);
  });
});

describe('PrismaProviderSyncRunRepository.countFinishedByProvider (#1999)', () => {
  it('counts each Provider\'s runs submitted since the time that finished, one that completed with item errors among them, and how many failed, leaving out older and unfinished runs', async () => {
    const repo = eachCallAsWriteRoute(integrationOwners().ingestion.providerSyncRuns, ['create', 'move']);
    const write = (status: ProviderSyncRunStatus, createdAt: Date) => seedSyncRun(repo, {
      ...SCHEDULED_SCORES_RUN, providerCode: ProviderCode.BALLDONTLIE, status,
      startedAt: null, completedAt: null, ...syncRunOutcome(), createdAt,
    });
    const since = new Date(NOW.getTime() - 60 * 60_000);
    await write(ProviderSyncRunStatus.COMPLETED, new Date(since.getTime() + 60_000));
    await write(ProviderSyncRunStatus.FAILED, new Date(since.getTime() + 120_000));
    await write(ProviderSyncRunStatus.COMPLETED, new Date(since.getTime() + 180_000));
    await write(ProviderSyncRunStatus.IN_PROGRESS, new Date(since.getTime() + 240_000));
    // A run that completed with item errors finished, and did not fail.
    await write(ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, new Date(since.getTime() + 300_000));
    await write(ProviderSyncRunStatus.FAILED, daysAgo(1));
    const provider = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });

    await expect(repo.countFinishedByProvider(since)).resolves.toEqual([{ providerId: provider.id, finished: 4, failed: 1 }]);
    await expect(repo.countFinishedByProvider(NOW)).resolves.toEqual([]);
  });
});

describe('PrismaProviderSyncRunRepository.move (#3160)', () => {
  it('[leaves-others] PrismaProviderSyncRunRepository.move moves only the named run, and only from a status its move starts from: a finished run stays finished and another run is untouched', async () => {
    const repo = eachCallAsWriteRoute(integrationOwners().ingestion.providerSyncRuns, ['create', 'move']);
    const create = (status: ProviderSyncRunStatus) => seedSyncRun(repo, {
      ...SCHEDULED_SCORES_RUN, providerCode: ProviderCode.BALLDONTLIE, status,
      startedAt: null, completedAt: null, ...syncRunOutcome(), createdAt: NOW,
    });
    const submitted = await create(ProviderSyncRunStatus.SUBMITTED);
    const neighbour = await create(ProviderSyncRunStatus.SUBMITTED);
    const finished = await create(ProviderSyncRunStatus.COMPLETED);

    await expect(repo.move(submitted.id, { move: SYNC_RUN_START, ...syncRunOutcome(), startedAt: NOW })).resolves.toBe(true);
    await expect(repo.move(finished.id, { move: SYNC_RUN_START, ...syncRunOutcome(), startedAt: NOW })).resolves.toBe(false);

    const statusOf = async (id: string) => (await getPrisma().providerSyncRun.findUniqueOrThrow({ where: { id }, select: { status: true, startedAt: true } }));
    await expect(statusOf(submitted.id)).resolves.toEqual({ status: ProviderSyncRunStatus.IN_PROGRESS, startedAt: NOW });
    await expect(statusOf(finished.id)).resolves.toEqual({ status: ProviderSyncRunStatus.COMPLETED, startedAt: null });
    await expect(statusOf(neighbour.id)).resolves.toEqual({ status: ProviderSyncRunStatus.SUBMITTED, startedAt: null });
  });

  it('[leaves-others] the ledger\'s move to completed with item errors ends only an IN_PROGRESS run, keeping its count of failed items and what it changed, and no move leaves that end', async () => {
    const repo = eachCallAsWriteRoute(integrationOwners().ingestion.providerSyncRuns, ['create', 'move']);
    const create = (status: ProviderSyncRunStatus) => seedSyncRun(repo, {
      ...SCHEDULED_SCORES_RUN, providerCode: ProviderCode.BALLDONTLIE, status,
      startedAt: null, completedAt: null, ...syncRunOutcome(), createdAt: NOW,
    });
    const running = await create(ProviderSyncRunStatus.IN_PROGRESS);
    const neighbour = await create(ProviderSyncRunStatus.IN_PROGRESS);
    const submitted = await create(ProviderSyncRunStatus.SUBMITTED);
    const finished = await create(ProviderSyncRunStatus.COMPLETED);
    const failed = await create(ProviderSyncRunStatus.FAILED);
    const withItemErrors = { move: SYNC_RUN_COMPLETE_WITH_ITEM_ERRORS, ...syncRunOutcome({ changedCount: 4, errorCount: 2 }), completedAt: NOW };

    await expect(repo.move(running.id, withItemErrors)).resolves.toBe(true);
    for (const other of [submitted, finished, failed]) await expect(repo.move(other.id, withItemErrors)).resolves.toBe(false);
    // The end is final: it is not started, completed, failed or deferred again.
    for (const move of [SYNC_RUN_START, SYNC_RUN_COMPLETE, SYNC_RUN_FAIL, SYNC_RUN_DEFER, SYNC_RUN_COMPLETE_WITH_ITEM_ERRORS]) {
      await expect(repo.move(running.id, { move, ...syncRunOutcome() })).resolves.toBe(false);
    }

    const rowOf = (id: string) => getPrisma().providerSyncRun.findUniqueOrThrow({ where: { id }, select: { status: true, errorCount: true, changedCount: true, completedAt: true } });
    await expect(rowOf(running.id)).resolves.toEqual({ status: ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, errorCount: 2, changedCount: 4, completedAt: NOW });
    await expect(rowOf(neighbour.id)).resolves.toMatchObject({ status: ProviderSyncRunStatus.IN_PROGRESS, errorCount: 0 });
    await expect(rowOf(submitted.id)).resolves.toMatchObject({ status: ProviderSyncRunStatus.SUBMITTED });
    await expect(rowOf(finished.id)).resolves.toMatchObject({ status: ProviderSyncRunStatus.COMPLETED, errorCount: 0 });
    await expect(rowOf(failed.id)).resolves.toMatchObject({ status: ProviderSyncRunStatus.FAILED });
  });
});
