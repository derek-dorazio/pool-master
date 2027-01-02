import { expect } from '@jest/globals';
import { executeFeedRun } from '../../support/fetch-then-write';
import { SCHEDULED_SCORES_RUN } from '../../support/sync-run-fixtures';
import { JobStartedAs, BackgroundJobType, ItemsEnd, JobErrorType, JobTrigger, ProviderCode, Sport, SYNC_RUN_COMPLETE, SYNC_RUN_COMPLETE_WITH_ITEM_ERRORS, SYNC_RUN_DEFER, SYNC_RUN_FAIL, SYNC_RUN_START, SyncWriteDisposition, SyncWriteSubject, type ProviderSyncRun } from '@poolmaster/shared/domain';
import { emptySyncWriteDiagnostics } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import { ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { SyncOrchestrator } from '../../../packages/core-api/src/modules/ingestion/core/sync-orchestrator';
import type { IngestionJobRecord } from '../../../packages/core-api/src/modules/ingestion/core/event-feed-sync';
import type { ProviderSyncRunRepository } from '@poolmaster/shared/db';
import { mockFn } from '../../support/mock-fn';
import { ProviderRateLimitedError } from '../../../packages/core-api/src/modules/ingestion/core/provider-call-policy';
import { inMemorySyncRuns } from '../../support/in-memory-sync-runs';
import { TEST_JOB_START } from '../../support/in-memory-background-jobs';
import { fakeLogger } from '../../support/fake-logger';
import { syncWriteDispositionDefinitions } from '../../../packages/core-api/src/composition/definitions';
import { ITEM_ERRORS_KEPT, ITEM_ERROR_TEXT_KEPT, SyncRowFailureReason } from '@poolmaster/shared/domain';
import { summarizeSyncWriteRows, type FailedSyncRow, type SyncWriteDetailRow } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import { z } from 'zod';

function createSyncRun(overrides: Partial<ProviderSyncRun> = {}): ProviderSyncRun {
  return {
    id: 'sync-run-1',
    providerId: 'provider-row-1',
    providerCode: ProviderCode.TEST_DATA,
    providerName: 'Mock provider',
    sport: Sport.GOLF,
    eventId: 'event-1',
    ...SCHEDULED_SCORES_RUN,
    status: 'SUBMITTED',
    startedAt: null,
    completedAt: null,
    createdAt: new Date('2026-05-30T12:00:00.000Z'),
    kind: 'FIELD',
    outcomeCode: null,
    errorMessage: null,
    stats: {},
    changedCount: null,
    errorCount: 0,
    ...overrides,
  };
}

function createJob(overrides: Partial<IngestionJobRecord> = {}): IngestionJobRecord {
  return {
    jobType: 'EVENT_PARTICIPANTS_SYNC',
    providerCode: ProviderCode.BALLDONTLIE,
    sport: Sport.GOLF,
    eventExternalId: 'event-1',
    status: 'COMPLETED',
    startedAt: new Date('2026-05-30T12:00:01.000Z'),
    completedAt: new Date('2026-05-30T12:00:02.000Z'),
    recordsProcessed: 3,
    usedRows: 3,
    errors: 0,
    errorLog: [],
    providerPayload: {
      
      rawCaptured: true,
      rawTruncated: false,
      raw: [],
    },
    stats: {
      events: 3,
      writeRows: 3,
      writeUnchanged: 1,
      writeCreated: 1,
      writeUpdated: 1,
      writeDeleted: 0,
    },
    writeDiagnostics: {
      summary: {
        total: 3,
        unchanged: 1,
        created: 1,
        updated: 1,
        deleted: 0,
      },
      rows: [
        {
          entityType: 'SportEvent',
          disposition: 'UPDATED',
          providerCode: ProviderCode.BALLDONTLIE,
          externalId: 'event-1',
          name: 'Event 1',
          before: { status: 'SCHEDULED' },
          after: { status: 'IN_PROGRESS' },
        },
        {
          entityType: 'SportEventParticipant',
          disposition: 'UNCHANGED',
          providerCode: ProviderCode.BALLDONTLIE,
          externalId: 'event-1',
          participantExternalId: 'golfer-1',
          name: 'Golfer 1',
          before: { seedNumber: 1 },
          after: { seedNumber: 1 },
        },
        {
          entityType: 'SportEventParticipant',
          disposition: 'CREATED',
          providerCode: ProviderCode.BALLDONTLIE,
          externalId: 'event-1',
          participantExternalId: 'golfer-2',
          name: 'Golfer 2',
          after: { seedNumber: 2 },
        },
      ],
    },
    warnings: [],
    ...overrides,
  };
}

describe('ProviderSyncRunLedger records each run\'s event and sport league (#1847)', () => {
  const now = new Date('2026-05-30T12:00:00.000Z');
  const scheduled = new SyncOrchestrator({ now: () => now }).normalizeRequest({
    source: 'SCHEDULED',
    actor: { type: 'SYSTEM', name: 'scheduler' },
    scope: { type: 'EVENT', sport: Sport.GOLF, providerCode: ProviderCode.BALLDONTLIE, eventId: 'provider-event', kinds: ['SCORES'] },
  });

  it('keeps on each run the event and sport league its caller names, through either write', async () => {
    const ledger = new ProviderSyncRunLedger(inMemorySyncRuns(), syncWriteDispositionDefinitions, () => new Date());
    const named = { normalizedRequest: scheduled, providerCode: ProviderCode.BALLDONTLIE, submittedAt: now, sportEventId: 'named-event', sportLeagueId: 'named-league' };

    const [run] = await ledger.createSubmissions({ ...named, trigger: JobTrigger.SCHEDULE });
    const [withJob] = await ledger.createSubmissionsWithJob({
      ...named,
      trigger: JobTrigger.ADMIN,
      job: () => ({ type: BackgroundJobType.SYNC_EVENT_SCORES, payload: {}, start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }),
    });

    expect(run).toMatchObject({ sportEventId: 'named-event', sportLeagueId: 'named-league' });
    expect(withJob).toMatchObject({ sportEventId: 'named-event', sportLeagueId: 'named-league' });
  });
});

describe('ProviderSyncRunLedger', () => {
  it('writes a manual sync\'s SUBMITTED runs through the one write that also queues their job, handing the job the runs', async () => {
    const now = new Date('2026-05-30T12:00:00.000Z');
    const normalizedRequest = new SyncOrchestrator({ now: () => now }).normalizeRequest({
      source: 'MANUAL',
      actor: { type: 'ROOT_ADMIN', userId: 'admin-1', email: 'admin@example.com' },
      scope: { type: 'EVENT', sport: Sport.GOLF, providerCode: ProviderCode.BALLDONTLIE, eventId: 'event-1', kinds: ['FIELD', 'SCORES'] },
    });
    const syncRuns = inMemorySyncRuns();
    const ledger = new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => new Date());

    const runs = await ledger.createSubmissionsWithJob({
      normalizedRequest,
      providerCode: ProviderCode.BALLDONTLIE,
      submittedAt: now,
      trigger: JobTrigger.ADMIN,
      sportEventId: 'sport-event-1',
      sportLeagueId: 'pga-tour',
      job: (written) => ({ type: BackgroundJobType.SYNC_EVENT_FIELD, payload: { ids: written.map((run) => run.id) }, start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP }),
    });

    expect(syncRuns.create).not.toHaveBeenCalled();
    expect(runs.map((run) => [run.status, run.kind, run.createdAt, run.trigger])).toEqual([
      ['SUBMITTED', 'FIELD', now, JobTrigger.ADMIN],
      ['SUBMITTED', 'SCORES', now, JobTrigger.ADMIN],
    ]);
    expect(syncRuns.jobs.rows).toEqual([expect.objectContaining({ payload: { ids: runs.map((run) => run.id) } })]);
  });

  it('creates a scheduled run SUBMITTED, of the kind its feed syncs, with no outcome, error or counts yet', async () => {
    const now = new Date('2026-05-30T12:00:00.000Z');
    const normalizedRequest = new SyncOrchestrator({ now: () => now }).normalizeRequest({
      source: 'SCHEDULED',
      actor: { type: 'SYSTEM', name: 'scheduler' },
      scope: {
        type: 'EVENT',
        sport: Sport.GOLF,
        providerCode: ProviderCode.BALLDONTLIE,
        eventId: 'event-1',
        kinds: ['FIELD'],
      },
    });
    const providerSyncRunCreate = mockFn<ProviderSyncRunRepository['create']>(async (input) => ({
      ...createSyncRun(),
      ...input,
    }));
    const ledger = new ProviderSyncRunLedger({ create: providerSyncRunCreate, move: jest.fn(), findByBackgroundJobIds: jest.fn(), findSubmittedOfJob: jest.fn(), findInProgressOfJob: jest.fn(), createWithJob: jest.fn(), findManyByIds: jest.fn(), failInterrupted: jest.fn() }, syncWriteDispositionDefinitions, () => new Date());

    const runs = await ledger.createSubmissions({
      normalizedRequest,
      providerCode: ProviderCode.BALLDONTLIE,
      submittedAt: now,
      trigger: JobTrigger.SCHEDULE,
      sportEventId: 'sport-event-1',
      sportLeagueId: 'pga-tour',
    });

    expect(runs).toHaveLength(1);
    expect(providerSyncRunCreate).toHaveBeenCalledWith(expect.objectContaining({
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.GOLF,
      sportEventId: 'sport-event-1',
      status: 'SUBMITTED',
      createdAt: now,
      kind: 'FIELD',
      trigger: JobTrigger.SCHEDULE,
      outcomeCode: null,
      errorMessage: null,
      stats: {},
      changedCount: null,
      errorCount: 0,
    }));
  });

  it('marks a run IN_PROGRESS as it starts, then COMPLETED with no error, its counts and changed rows', async () => {
    const providerSyncRunUpdate = mockFn<ProviderSyncRunRepository['move']>(async () => true);
    const ledger = new ProviderSyncRunLedger({ create: jest.fn(), move: providerSyncRunUpdate, findByBackgroundJobIds: jest.fn(), findSubmittedOfJob: jest.fn(), findInProgressOfJob: jest.fn(), createWithJob: jest.fn(), findManyByIds: jest.fn(), failInterrupted: jest.fn() }, syncWriteDispositionDefinitions, () => new Date());
    const syncRun = createSyncRun();
    const job = createJob();

    await expect(executeFeedRun(ledger, syncRun, async () => job)).resolves.toBe(job);

    expect(providerSyncRunUpdate).toHaveBeenNthCalledWith(1, syncRun.id, expect.objectContaining({
      move: SYNC_RUN_START,
      startedAt: expect.any(Date),
      completedAt: null,
      outcomeCode: null,
      errorMessage: null,
      changedCount: null,
      errorCount: 0,
      details: {
        providerPayload: { rawCaptured: false, rawTruncated: false },
      },
    }));
    expect(providerSyncRunUpdate).toHaveBeenNthCalledWith(2, syncRun.id, expect.objectContaining({
      move: SYNC_RUN_COMPLETE,
      startedAt: expect.any(Date),
      completedAt: expect.any(Date),
      outcomeCode: null,
      errorMessage: null,
      stats: {
        events: 3,
        writeRows: 3,
        writeUnchanged: 1,
        writeCreated: 1,
        writeUpdated: 1,
        writeDeleted: 0,
      },
      // The rows it created or updated; the unchanged one is not counted.
      changedCount: 2,
      errorCount: 0,
      details: expect.objectContaining({
        jobPayload: expect.objectContaining({
          jobType: 'EVENT_PARTICIPANTS_SYNC',
          recordsProcessed: 3,
          errors: 0,
        }),
        providerPayload: job.providerPayload,
      }),
    }));
    const completed = providerSyncRunUpdate.mock.calls[1][1];
    expect(completed.details?.['jobPayload']).not.toHaveProperty('writeDiagnostics');
  });

  it('stores only the changed write rows while the summary still counts every row', async () => {
    const providerSyncRunUpdate = mockFn<ProviderSyncRunRepository['move']>(async () => true);
    const ledger = new ProviderSyncRunLedger({ create: jest.fn(), move: providerSyncRunUpdate, findByBackgroundJobIds: jest.fn(), findSubmittedOfJob: jest.fn(), findInProgressOfJob: jest.fn(), createWithJob: jest.fn(), findManyByIds: jest.fn(), failInterrupted: jest.fn() }, syncWriteDispositionDefinitions, () => new Date());
    const job = createJob();

    await executeFeedRun(ledger, createSyncRun(), async () => job);

    expect(providerSyncRunUpdate.mock.calls[1][1].details?.['writeDiagnostics']).toEqual({
      summary: { total: 3, unchanged: 1, created: 1, updated: 1, deleted: 0 },
      rows: [
        expect.objectContaining({ entityType: 'SportEvent', disposition: 'UPDATED' }),
        expect.objectContaining({ participantExternalId: 'golfer-2', disposition: 'CREATED' }),
      ],
    });
  });

  it('stores no write rows, only the summary, when a sync changed nothing', async () => {
    const providerSyncRunUpdate = mockFn<ProviderSyncRunRepository['move']>(async () => true);
    const ledger = new ProviderSyncRunLedger({ create: jest.fn(), move: providerSyncRunUpdate, findByBackgroundJobIds: jest.fn(), findSubmittedOfJob: jest.fn(), findInProgressOfJob: jest.fn(), createWithJob: jest.fn(), findManyByIds: jest.fn(), failInterrupted: jest.fn() }, syncWriteDispositionDefinitions, () => new Date());
    const unchangedRow = { id: 'row-1', entityType: SyncWriteSubject.SPORT_EVENT_PARTICIPANT, disposition: SyncWriteDisposition.UNCHANGED };
    const job = createJob({
      writeDiagnostics: {
        summary: { total: 2, unchanged: 2, created: 0, updated: 0, deleted: 0 },
        rows: [unchangedRow, { ...unchangedRow, id: 'row-2' }],
      },
    });

    await executeFeedRun(ledger, createSyncRun(), async () => job);

    expect(providerSyncRunUpdate.mock.calls[1][1].details?.['writeDiagnostics']).toEqual({
      summary: { total: 2, unchanged: 2, created: 0, updated: 0, deleted: 0 },
      rows: [],
    });
  });

  it('marks a run FAILED, with the job\'s first error as its error message and no changed count, when the ingestion job fails', async () => {
    const providerSyncRunUpdate = mockFn<ProviderSyncRunRepository['move']>(async () => true);
    const ledger = new ProviderSyncRunLedger({ create: jest.fn(), move: providerSyncRunUpdate, findByBackgroundJobIds: jest.fn(), findSubmittedOfJob: jest.fn(), findInProgressOfJob: jest.fn(), createWithJob: jest.fn(), findManyByIds: jest.fn(), failInterrupted: jest.fn() }, syncWriteDispositionDefinitions, () => new Date());
    const syncRun = createSyncRun();
    const failedJob = createJob({
      status: 'FAILED',
      recordsProcessed: 0,
      errors: 1,
      errorLog: [{ error: 'No provider registered', at: new Date('2026-05-30T12:00:02.000Z') }],
    });

    await expect(executeFeedRun(ledger, syncRun, async () => failedJob)).resolves.toBe(failedJob);

    expect(providerSyncRunUpdate).toHaveBeenNthCalledWith(2, syncRun.id, expect.objectContaining({
      move: SYNC_RUN_FAIL,
      completedAt: expect.any(Date),
      outcomeCode: null,
      errorMessage: 'No provider registered',
      changedCount: null,
      errorCount: 1,
    }));
  });

  it('marks a run FAILED with the error as its error message, and rethrows, when its feed throws', async () => {
    const providerSyncRunUpdate = mockFn<ProviderSyncRunRepository['move']>(async () => true);
    const ledger = new ProviderSyncRunLedger({ create: jest.fn(), move: providerSyncRunUpdate, findByBackgroundJobIds: jest.fn(), findSubmittedOfJob: jest.fn(), findInProgressOfJob: jest.fn(), createWithJob: jest.fn(), findManyByIds: jest.fn(), failInterrupted: jest.fn() }, syncWriteDispositionDefinitions, () => new Date());
    const syncRun = createSyncRun();
    const executionError = new Error('provider exploded');

    await expect(executeFeedRun(ledger, syncRun, async () => {
      throw executionError;
    })).rejects.toThrow('provider exploded');

    expect(providerSyncRunUpdate).toHaveBeenCalledTimes(2);
    expect(providerSyncRunUpdate).toHaveBeenNthCalledWith(2, syncRun.id, expect.objectContaining({
      move: SYNC_RUN_FAIL,
      startedAt: expect.any(Date),
      completedAt: expect.any(Date),
      outcomeCode: null,
      errorMessage: 'provider exploded',
      changedCount: null,
      errorCount: 1,
      details: {
        providerPayload: { rawCaptured: false, rawTruncated: false },
        failurePayload: {
          error: {
            name: 'Error',
            message: 'provider exploded',
          },
        },
      },
    }));
  });

  it('marks a run FAILED with what it counted, its details and its error\'s code, keeping its start', async () => {
    const providerSyncRunUpdate = mockFn<ProviderSyncRunRepository['move']>(async () => true);
    const ledger = new ProviderSyncRunLedger({ create: jest.fn(), move: providerSyncRunUpdate, findByBackgroundJobIds: jest.fn(), findSubmittedOfJob: jest.fn(), findInProgressOfJob: jest.fn(), createWithJob: jest.fn(), findManyByIds: jest.fn(), failInterrupted: jest.fn() }, syncWriteDispositionDefinitions, () => new Date());
    const syncRun = createSyncRun();

    const startedAt = new Date('2026-12-06T12:00:00.000Z');

    await ledger.failRun(syncRun, startedAt, new Error('unsupported feed'), { stats: { created: 2 }, details: { seasons: [] }, errorCode: 'PROVIDER_LEAGUE_REFUSED' });

    expect(providerSyncRunUpdate).toHaveBeenCalledWith(syncRun.id, expect.objectContaining({
      move: SYNC_RUN_FAIL,
      startedAt,
      completedAt: expect.any(Date),
      outcomeCode: null,
      errorMessage: 'unsupported feed',
      stats: { created: 2 },
      errorCount: 1,
      details: {
        seasons: [],
        failurePayload: {
          error: {
            name: 'Error',
            message: 'unsupported feed',
            code: 'PROVIDER_LEAGUE_REFUSED',
          },
        },
      },
    }));
  });

  it('puts a run the provider turned away back to SUBMITTED, as before its try began, and opens no failed-sync finding', async () => {
    const providerSyncRunUpdate = mockFn<ProviderSyncRunRepository['move']>(async () => true);
    const checkRunOutcome = jest.fn(async (_run: unknown, _outcome: unknown) => undefined);
    const ledger = new ProviderSyncRunLedger({ create: jest.fn(), move: providerSyncRunUpdate, findByBackgroundJobIds: jest.fn(), findSubmittedOfJob: jest.fn(), findInProgressOfJob: jest.fn(), createWithJob: jest.fn(), findManyByIds: jest.fn(), failInterrupted: jest.fn() }, syncWriteDispositionDefinitions, () => new Date(), undefined, { checkRunOutcome, checkEvent: jest.fn() });
    const syncRun = createSyncRun();

    await ledger.failRun(syncRun, new Date(), new Error('feed failed', { cause: new ProviderRateLimitedError(ProviderCode.BALLDONTLIE, new Date(), 'its circuit is open') }));

    expect(providerSyncRunUpdate).toHaveBeenCalledWith(syncRun.id, {
      move: SYNC_RUN_DEFER, startedAt: null, completedAt: null, outcomeCode: null, errorMessage: null, stats: {}, changedCount: null, errorCount: 0,
    });
    expect(checkRunOutcome).not.toHaveBeenCalled();
  });

  it('says a failure it could not write is unrecorded, so the job fails and its retry marks the run (#1445)', async () => {
    const ledger = new ProviderSyncRunLedger({ create: jest.fn(), move: jest.fn(async () => { throw new Error('database down'); }), findByBackgroundJobIds: jest.fn(), findSubmittedOfJob: jest.fn(), findInProgressOfJob: jest.fn(), createWithJob: jest.fn(), findManyByIds: jest.fn(), failInterrupted: jest.fn() }, syncWriteDispositionDefinitions, () => new Date());

    await expect(ledger.failRun(createSyncRun(), new Date(), new Error('feed down'))).rejects.toMatchObject({ name: 'SyncRunOutcomeUnrecordedError' });
  });
});

describe('ProviderSyncRunLedger checks each completed run\'s event for its sync\'s finding (#1999)', () => {
  const linked = { sportLeagueId: 'nfl', sportEventId: 'week-1' };
  // The runs' writes go nowhere: these tests read the checks only.
  const syncRunsIgnoringWrites = () => ({ ...inMemorySyncRuns(), move: mockFn<ProviderSyncRunRepository['move']>(async () => true) });

  it.each([
    ['FIELD', 'NO_PROVIDER_PARTICIPANTS'],
  ] as const)('raises the %s run\'s %s finding on its event when the run warned of it', async (kind, findingKind) => {
    const findings = { checkEvent: jest.fn(async (_check: unknown) => undefined), checkRunOutcome: jest.fn(async (_run: unknown, _outcome: unknown, _itemErrorCount?: number) => undefined) };
    const ledger = new ProviderSyncRunLedger(syncRunsIgnoringWrites(), syncWriteDispositionDefinitions, () => new Date(), undefined, findings);

    await executeFeedRun(ledger, createSyncRun({ kind, ...linked }), async () => createJob({ warnings: [{ code: findingKind, reasonCode: null, message: 'Nothing came back.' }] }));

    expect(findings.checkEvent).toHaveBeenCalledWith({ kind: findingKind, sportLeagueId: 'nfl', sportEventId: 'week-1', provider: { id: 'provider-row-1', code: ProviderCode.TEST_DATA }, found: true });
  });

  it('raises nothing for a scores run that brought no updates, since the sync tick raises that once the league\'s quiet window has passed, and resolves it on a run that brought some (#2094)', async () => {
    const findings = { checkEvent: jest.fn(async (_check: unknown) => undefined), checkRunOutcome: jest.fn(async (_run: unknown, _outcome: unknown, _itemErrorCount?: number) => undefined) };
    const ledger = new ProviderSyncRunLedger(syncRunsIgnoringWrites(), syncWriteDispositionDefinitions, () => new Date(), undefined, findings);

    await executeFeedRun(ledger, createSyncRun({ kind: 'SCORES', ...linked }), async () => createJob({ warnings: [{ code: 'NO_PROVIDER_LIVE_SCORES', reasonCode: null, message: 'Nothing came back.' }] }));
    expect(findings.checkEvent).not.toHaveBeenCalled();

    await executeFeedRun(ledger, createSyncRun({ kind: 'SCORES', ...linked }), async () => createJob());
    expect(findings.checkEvent).toHaveBeenCalledWith({ kind: 'NO_PROVIDER_LIVE_SCORES', sportLeagueId: 'nfl', sportEventId: 'week-1', provider: { id: 'provider-row-1', code: ProviderCode.TEST_DATA }, found: false });
  });

  it('resolves the event\'s finding when a completed run did not warn of it', async () => {
    const findings = { checkEvent: jest.fn(async (_check: unknown) => undefined), checkRunOutcome: jest.fn(async (_run: unknown, _outcome: unknown, _itemErrorCount?: number) => undefined) };
    const ledger = new ProviderSyncRunLedger(syncRunsIgnoringWrites(), syncWriteDispositionDefinitions, () => new Date(), undefined, findings);

    await executeFeedRun(ledger, createSyncRun(linked), async () => createJob());

    expect(findings.checkEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: 'NO_PROVIDER_PARTICIPANTS', found: false }));
  });

  it('checks nothing for a run whose job failed, or a run linked to no event of ours', async () => {
    const findings = { checkEvent: jest.fn(async (_check: unknown) => undefined), checkRunOutcome: jest.fn(async (_run: unknown, _outcome: unknown, _itemErrorCount?: number) => undefined) };
    const ledger = new ProviderSyncRunLedger(syncRunsIgnoringWrites(), syncWriteDispositionDefinitions, () => new Date(), undefined, findings);

    await executeFeedRun(ledger, createSyncRun(linked), async () => createJob({ status: 'FAILED', errors: 1, errorLog: [{ error: 'down', at: new Date() }] }));
    await executeFeedRun(ledger, createSyncRun(), async () => createJob());

    expect(findings.checkEvent).not.toHaveBeenCalled();
  });

  it('returns the completed job and logs the failure when the findings check throws after the run is recorded', async () => {
    const findings = { checkEvent: jest.fn(async (_check: unknown) => { throw new Error('connection reset'); }), checkRunOutcome: jest.fn(async (_run: unknown, _outcome: unknown, _itemErrorCount?: number) => undefined) };
    const logger = fakeLogger();
    const ledger = new ProviderSyncRunLedger(syncRunsIgnoringWrites(), syncWriteDispositionDefinitions, () => new Date(), logger, findings);
    const job = createJob();

    await expect(executeFeedRun(ledger, createSyncRun(linked), async () => job)).resolves.toBe(job);

    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.syncFinding.checkFailed' }), expect.any(String));
  });
});

describe('ProviderSyncRunLedger checks each run\'s outcome for its failed-sync finding (#2092)', () => {
  const linked = { sportLeagueId: 'nfl', sportEventId: 'week-1' };
  const syncRunsIgnoringWrites = () => ({ ...inMemorySyncRuns(), move: mockFn<ProviderSyncRunRepository['move']>(async () => true) });
  const checks = () => ({ checkEvent: jest.fn(async (_check: unknown) => undefined), checkRunOutcome: jest.fn(async (_run: unknown, _outcome: unknown, _itemErrorCount?: number) => undefined) });

  it('checks a completed run as COMPLETED, so its failed-sync finding resolves', async () => {
    const findings = checks();
    const ledger = new ProviderSyncRunLedger(syncRunsIgnoringWrites(), syncWriteDispositionDefinitions, () => new Date(), undefined, findings);
    const run = createSyncRun(linked);

    await executeFeedRun(ledger, run, async () => createJob());

    expect(findings.checkRunOutcome).toHaveBeenCalledTimes(1);
    expect(findings.checkRunOutcome).toHaveBeenCalledWith(run, 'COMPLETED', 0);
  });

  it('checks a run whose job failed as FAILED, and checks its event for nothing else', async () => {
    const findings = checks();
    const ledger = new ProviderSyncRunLedger(syncRunsIgnoringWrites(), syncWriteDispositionDefinitions, () => new Date(), undefined, findings);
    const run = createSyncRun(linked);

    await executeFeedRun(ledger, run, async () => createJob({ status: 'FAILED', errors: 1, errorLog: [{ error: 'down', at: new Date() }] }));

    expect(findings.checkRunOutcome).toHaveBeenCalledWith(run, 'FAILED');
    expect(findings.checkEvent).not.toHaveBeenCalled();
  });

  it('checks a run whose feed threw as FAILED once, and still throws the feed\'s error', async () => {
    const findings = checks();
    const ledger = new ProviderSyncRunLedger(syncRunsIgnoringWrites(), syncWriteDispositionDefinitions, () => new Date(), undefined, findings);
    const run = createSyncRun(linked);

    await expect(executeFeedRun(ledger, run, async () => { throw new Error('provider down'); })).rejects.toThrow('provider down');

    expect(findings.checkRunOutcome).toHaveBeenCalledTimes(1);
    expect(findings.checkRunOutcome).toHaveBeenCalledWith(run, 'FAILED');
  });

  it('checks a run it fails as FAILED', async () => {
    const findings = checks();
    const ledger = new ProviderSyncRunLedger(syncRunsIgnoringWrites(), syncWriteDispositionDefinitions, () => new Date(), undefined, findings);
    const run = createSyncRun(linked);

    await ledger.failRun(run, new Date(), new Error('Interrupted'));

    expect(findings.checkRunOutcome).toHaveBeenCalledWith(run, 'FAILED');
  });
});

describe('ProviderSyncRunLedger fails the runs an interrupted job left in progress (#1828)', () => {
  const checks = () => ({ checkEvent: jest.fn(async (_check: unknown) => undefined), checkRunOutcome: jest.fn(async (_run: unknown, _outcome: unknown, _itemErrorCount?: number) => undefined) });

  /** A run of `jobId` in `status`, written to `syncRuns`. */
  async function runOf(syncRuns: ReturnType<typeof inMemorySyncRuns>, jobId: string | null, status: ProviderSyncRun['status'], stats: Record<string, number> = {}) {
    return syncRuns.seed({
      providerCode: ProviderCode.BALLDONTLIE,
      kind: 'SCORES',
      trigger: JobTrigger.SCHEDULE,
      sportLeagueId: 'nfl',
      sportEventId: 'week-1',
      backgroundJobId: jobId,
      status,
      startedAt: status === 'SUBMITTED' ? null : new Date('2026-12-05T12:00:00.000Z'),
      completedAt: status === 'COMPLETED' ? new Date('2026-12-05T12:01:00.000Z') : null,
      outcomeCode: null,
      errorMessage: null,
      stats,
      changedCount: status === 'COMPLETED' ? 3 : null,
      errorCount: 0,
    });
  }

  it('fails only the job\'s IN_PROGRESS runs as INTERRUPTED, keeping their stats, checks each as FAILED, and answers how many', async () => {
    const syncRuns = inMemorySyncRuns();
    const findings = checks();
    const ledger = new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => new Date(), undefined, findings);
    const interrupted = await runOf(syncRuns, 'job-1', 'IN_PROGRESS', { updated: 4 });
    const completed = await runOf(syncRuns, 'job-1', 'COMPLETED');
    const submitted = await runOf(syncRuns, 'job-1', 'SUBMITTED');
    const otherJobs = await runOf(syncRuns, 'job-2', 'IN_PROGRESS');

    const failed = await ledger.failInterruptedRunsOfJob('job-1');

    expect(failed).toBe(1);
    expect(syncRuns.rows.find((run) => run.id === interrupted.id)).toMatchObject({
      status: 'FAILED',
      outcomeCode: 'INTERRUPTED',
      errorMessage: 'Interrupted: an earlier try of this sync stopped before it finished',
      stats: { updated: 4 },
      changedCount: null,
      errorCount: 1,
      completedAt: expect.any(Date),
    });
    expect(syncRuns.rows.find((run) => run.id === completed.id)).toMatchObject({ status: 'COMPLETED', outcomeCode: null, changedCount: 3 });
    expect(syncRuns.rows.find((run) => run.id === submitted.id)?.status).toBe('SUBMITTED');
    expect(syncRuns.rows.find((run) => run.id === otherJobs.id)?.status).toBe('IN_PROGRESS');
    expect(findings.checkRunOutcome).toHaveBeenCalledTimes(1);
    expect(findings.checkRunOutcome).toHaveBeenCalledWith(expect.objectContaining({ id: interrupted.id }), 'FAILED');
  });

  it('leaves a run its try finished between the read and the write as it ended, and checks no finding for it', async () => {
    const syncRuns = inMemorySyncRuns();
    const findings = checks();
    const ledger = new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => new Date(), undefined, findings);
    const run = await runOf(syncRuns, 'job-1', 'IN_PROGRESS');
    syncRuns.findInProgressOfJob.mockImplementationOnce(async () => {
      const readAsInProgress = { ...run };
      // The try that holds the job records its run's outcome just after this read.
      Object.assign(syncRuns.rows[0], { status: 'COMPLETED', changedCount: 2 });
      return [readAsInProgress];
    });

    const failed = await ledger.failInterruptedRunsOfJob('job-1');

    expect(failed).toBe(0);
    expect(syncRuns.rows.find((row) => row.id === run.id)).toMatchObject({ status: 'COMPLETED', outcomeCode: null, changedCount: 2 });
    expect(findings.checkRunOutcome).not.toHaveBeenCalled();
  });

  it('on giving up a job, also fails its SUBMITTED runs and the never-started run its payload names, leaving finished runs alone', async () => {
    const syncRuns = inMemorySyncRuns();
    const findings = checks();
    const ledger = new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => new Date(), undefined, findings);
    const started = await runOf(syncRuns, 'job-1', 'IN_PROGRESS');
    const submittedOfJob = await runOf(syncRuns, 'job-1', 'SUBMITTED');
    const completed = await runOf(syncRuns, 'job-1', 'COMPLETED');
    // A Sync now's run names its job only once a try starts it.
    const neverStarted = await runOf(syncRuns, null, 'SUBMITTED');

    const failed = await ledger.failAbandonedRunsOfJob('job-1', [neverStarted.id, started.id]);

    expect(failed).toBe(3);
    const statusOf = (id: string) => syncRuns.rows.find((row) => row.id === id)?.status;
    expect([started.id, submittedOfJob.id, neverStarted.id].map(statusOf)).toEqual(['FAILED', 'FAILED', 'FAILED']);
    expect(statusOf(completed.id)).toBe('COMPLETED');
    expect(findings.checkRunOutcome).toHaveBeenCalledTimes(3);
  });

  it('on giving up a job that names no run, reads only the runs naming the job', async () => {
    const syncRuns = inMemorySyncRuns();
    const ledger = new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => new Date(), undefined, checks());
    await runOf(syncRuns, 'job-1', 'SUBMITTED');

    expect(await ledger.failAbandonedRunsOfJob('job-1')).toBe(1);
    expect(syncRuns.findManyByIds).not.toHaveBeenCalled();
  });

  it('leaves a run the sweep failed as interrupted FAILED when its try then completes it, checks no finding, and logs the refused move', async () => {
    const syncRuns = inMemorySyncRuns();
    const findings = checks();
    const logger = fakeLogger();
    const ledger = new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => new Date(), logger, findings);
    const run = await runOf(syncRuns, 'job-1', 'IN_PROGRESS');
    await ledger.failInterruptedRunsOfJob('job-1');
    findings.checkRunOutcome.mockClear();

    await ledger.completeRun(run, new Date('2026-12-05T12:00:00.000Z'), { outcomeCode: null, stats: {}, usedRows: 0, writeDiagnostics: emptySyncWriteDiagnostics() });

    expect(syncRuns.rows.find((row) => row.id === run.id)).toMatchObject({ status: 'FAILED', outcomeCode: 'INTERRUPTED' });
    expect(findings.checkRunOutcome).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.syncRun.alreadyMoved' }), expect.any(String));
  });

  it('leaves a run the sweep failed as interrupted FAILED when its try then fails it, and checks no finding a second time', async () => {
    const syncRuns = inMemorySyncRuns();
    const findings = checks();
    const ledger = new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => new Date(), fakeLogger(), findings);
    const run = await runOf(syncRuns, 'job-1', 'IN_PROGRESS');
    await ledger.failInterruptedRunsOfJob('job-1');
    findings.checkRunOutcome.mockClear();

    await ledger.failRun(run, null, new Error('feed down'));

    expect(syncRuns.rows.find((row) => row.id === run.id)).toMatchObject({ status: 'FAILED', outcomeCode: 'INTERRUPTED' });
    expect(findings.checkRunOutcome).not.toHaveBeenCalled();
  });

  it('ends a job\'s try, starting nothing, when the deferred run it read as SUBMITTED was failed by the sweep before it could start it', async () => {
    const syncRuns = inMemorySyncRuns();
    const ledger = new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => new Date(), fakeLogger(), checks());
    const run = await runOf(syncRuns, 'job-1', 'SUBMITTED');
    syncRuns.findSubmittedOfJob.mockImplementationOnce(async () => {
      const readAsSubmitted = { ...run };
      // The sweep fails the run just after this read.
      Object.assign(syncRuns.rows[0], { status: 'FAILED', outcomeCode: 'INTERRUPTED' });
      return readAsSubmitted;
    });

    await expect(ledger.startRunOfJob(
      { providerCode: ProviderCode.BALLDONTLIE, kind: 'SCORES', trigger: JobTrigger.SCHEDULE, sportLeagueId: 'nfl', sportEventId: 'week-1' },
      { jobId: 'job-1' },
    )).rejects.toMatchObject({ name: 'SyncRunAlreadyMovedError' });
    expect(syncRuns.rows).toHaveLength(1);
    expect(syncRuns.rows[0]).toMatchObject({ status: 'FAILED', outcomeCode: 'INTERRUPTED' });
  });

  it('runs no feed for a submitted run another writer already ended, and leaves the run as it ended', async () => {
    const syncRuns = inMemorySyncRuns();
    const findings = checks();
    const ledger = new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => new Date(), fakeLogger(), findings);
    const run = await runOf(syncRuns, null, 'SUBMITTED');
    Object.assign(syncRuns.rows[0], { status: 'FAILED', outcomeCode: 'INTERRUPTED' });
    const feed = jest.fn(async () => createJob());

    await expect(executeFeedRun(ledger, run, feed)).rejects.toMatchObject({ name: 'SyncRunAlreadyMovedError' });
    expect(feed).not.toHaveBeenCalled();
    expect(syncRuns.rows[0]).toMatchObject({ status: 'FAILED', outcomeCode: 'INTERRUPTED' });
    expect(findings.checkRunOutcome).not.toHaveBeenCalled();
  });

  it('keeps the outcome of a run the sweep ended while its feed ran, and checks neither its outcome nor its event', async () => {
    const syncRuns = inMemorySyncRuns();
    const findings = checks();
    const ledger = new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => new Date(), fakeLogger(), findings);
    const run = await runOf(syncRuns, null, 'SUBMITTED');
    const job = createJob();
    const feed = jest.fn(async () => {
      Object.assign(syncRuns.rows[0], { status: 'FAILED', outcomeCode: 'INTERRUPTED' });
      return job;
    });

    await expect(executeFeedRun(ledger, run, feed)).resolves.toBe(job);
    expect(syncRuns.rows[0]).toMatchObject({ status: 'FAILED', outcomeCode: 'INTERRUPTED' });
    expect(findings.checkRunOutcome).not.toHaveBeenCalled();
    expect(findings.checkEvent).not.toHaveBeenCalled();
  });

  it('writes nothing for a job with no run in progress', async () => {
    const syncRuns = inMemorySyncRuns();
    const ledger = new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => new Date(), undefined, checks());
    await runOf(syncRuns, 'job-1', 'COMPLETED');

    expect(await ledger.failInterruptedRunsOfJob('job-1')).toBe(0);
    expect(syncRuns.failInterrupted).not.toHaveBeenCalled();
  });
});

describe('ProviderSyncRunLedger ends a run whose items failed by the one rule (#4476)', () => {
  const STARTED_AT = new Date('2026-12-06T12:00:00.000Z');
  const linked = { sportLeagueId: 'nfl' };
  const failedSeason = (id: string) => ({ name: 'season', subjectId: id, errorType: JobErrorType.OTHER, error: `Season ${id} could not be written` });
  function setup(moved = true) {
    const move = mockFn<ProviderSyncRunRepository['move']>(async () => moved);
    const findings = { checkEvent: jest.fn(async (_check: unknown) => undefined), checkRunOutcome: jest.fn(async (_run: unknown, _outcome: unknown, _itemErrorCount?: number) => undefined) };
    const logger = fakeLogger();
    const ledger = new ProviderSyncRunLedger({ ...inMemorySyncRuns(), move }, syncWriteDispositionDefinitions, () => new Date('2026-12-06T12:00:05.000Z'), logger, findings);
    return { move, findings, logger, ledger };
  }
  const write = (done: number, failed: ReturnType<typeof failedSeason>[]) => ({
    stats: { seasons: done + failed.length },
    writeDiagnostics: emptySyncWriteDiagnostics(),
    details: { seasons: ['2026'] },
    items: { done, failed },
    cause: new Error('Season s-2 could not be written'),
  });

  it('ends a run some of whose items failed COMPLETED_WITH_ITEM_ERRORS, keeping what it wrote, the count of failed items and each of them in its details, and answers that end', async () => {
    const { move, findings, logger, ledger } = setup();
    const run = createSyncRun(linked);

    await expect(ledger.endRunWithItemErrors(run, STARTED_AT, write(2, [failedSeason('s-2')]))).resolves.toBe(ItemsEnd.COMPLETED_WITH_ITEM_ERRORS);

    expect(move).toHaveBeenCalledTimes(1);
    expect(move).toHaveBeenCalledWith(run.id, expect.objectContaining({
      move: SYNC_RUN_COMPLETE_WITH_ITEM_ERRORS,
      startedAt: STARTED_AT,
      completedAt: new Date('2026-12-06T12:00:05.000Z'),
      outcomeCode: null,
      errorMessage: null,
      changedCount: 0,
      errorCount: 1,
      stats: expect.objectContaining({ seasons: 3 }),
      details: expect.objectContaining({
        seasons: ['2026'],
        itemErrors: { count: 1, items: [failedSeason('s-2')] },
      }),
    }));
    expect(findings.checkRunOutcome).toHaveBeenCalledTimes(1);
    expect(findings.checkRunOutcome).toHaveBeenCalledWith(run, 'COMPLETED_WITH_ITEM_ERRORS', 1);
    expect(logger.warn).toHaveBeenCalledWith({ action: 'ingestion.syncRun.completedWithItemErrors', data: { syncRunId: run.id, providerId: run.providerId, kind: run.kind, itemErrorCount: 1 } }, expect.any(String));
  });

  it('ends a run not one item of which was done FAILED, of the cause it is given, with every failed item counted and kept', async () => {
    const { move, findings, ledger } = setup();
    const run = createSyncRun(linked);

    await expect(ledger.endRunWithItemErrors(run, STARTED_AT, { ...write(0, [failedSeason('s-1'), failedSeason('s-2')]), errorCode: 'PROVIDER_LEAGUE_REFUSED' })).resolves.toBe(ItemsEnd.FAILED);

    expect(move).toHaveBeenCalledTimes(1);
    expect(move).toHaveBeenCalledWith(run.id, expect.objectContaining({
      move: SYNC_RUN_FAIL,
      startedAt: STARTED_AT,
      errorMessage: 'Season s-2 could not be written',
      errorCount: 2,
      details: expect.objectContaining({
        seasons: ['2026'],
        itemErrors: { count: 2, items: [failedSeason('s-1'), failedSeason('s-2')] },
        failurePayload: { error: expect.objectContaining({ code: 'PROVIDER_LEAGUE_REFUSED' }) },
      }),
    }));
    expect(findings.checkRunOutcome).toHaveBeenCalledWith(run, 'FAILED');
  });

  it('ends a run none of whose items failed COMPLETED, with no error count and no item errors in its details', async () => {
    const { move, findings, ledger } = setup();
    const run = createSyncRun(linked);

    await expect(ledger.endRunWithItemErrors(run, STARTED_AT, write(3, []))).resolves.toBe(ItemsEnd.COMPLETED);

    expect(move).toHaveBeenCalledTimes(1);
    const [, written] = move.mock.calls[0];
    expect(written).toMatchObject({ move: SYNC_RUN_COMPLETE, errorCount: 0 });
    expect(written.details).not.toHaveProperty('itemErrors');
    expect(findings.checkRunOutcome).toHaveBeenCalledWith(run, 'COMPLETED', 0);
  });

  it('checks no finding and logs no end for a run another writer ended first', async () => {
    const { findings, logger, ledger } = setup(false);

    await expect(ledger.endRunWithItemErrors(createSyncRun(linked), STARTED_AT, write(2, [failedSeason('s-2')]))).resolves.toBe(ItemsEnd.COMPLETED_WITH_ITEM_ERRORS);

    expect(findings.checkRunOutcome).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.syncRun.completedWithItemErrors' }), expect.any(String));
  });
});

describe('ProviderSyncRunLedger ends a run by the provider\'s rows it could and could not use (#4494)', () => {
  const STARTED_AT = new Date('2026-12-06T12:00:00.000Z');
  const failedRow = (externalId: string, error = 'strokes: not a number'): FailedSyncRow => ({ entityType: SyncWriteSubject.SPORT_EVENT_PARTICIPANT_STANDING, disposition: SyncWriteDisposition.FAILED, failureReason: SyncRowFailureReason.UNREADABLE, error, providerCode: ProviderCode.BALLDONTLIE, externalId });
  const notMatched = { entityType: SyncWriteSubject.SPORT_EVENT_PARTICIPANT, disposition: SyncWriteDisposition.NOT_MATCHED, externalId: 'golfer-9' };
  const write = (usedRows: number, rows: SyncWriteDetailRow[]) => ({ outcomeCode: null, stats: {}, usedRows, writeDiagnostics: summarizeSyncWriteRows(rows) });
  function setup() {
    const move = mockFn<ProviderSyncRunRepository['move']>(async () => true);
    const findings = { checkEvent: jest.fn(async (_check: unknown) => undefined), checkRunOutcome: jest.fn(async (..._check: unknown[]) => undefined) };
    const ledger = new ProviderSyncRunLedger({ ...inMemorySyncRuns(), move }, syncWriteDispositionDefinitions, () => new Date('2026-12-06T12:00:05.000Z'), fakeLogger(), findings);
    return { move, findings, ledger };
  }

  it('completes a run that used some rows and set one aside with item errors, counting it once as the run\'s error count and keeping its row', async () => {
    const { move, findings, ledger } = setup();
    const run = createSyncRun();

    await expect(ledger.completeRun(run, STARTED_AT, write(2, [failedRow('g1')]))).resolves.toEqual({ done: 2, failed: 1 });

    expect(move).toHaveBeenCalledWith(run.id, expect.objectContaining({
      move: SYNC_RUN_COMPLETE_WITH_ITEM_ERRORS, errorCount: 1, errorMessage: null, details: { writeDiagnostics: expect.objectContaining({ rows: [failedRow('g1')] }) },
    }));
    expect(findings.checkRunOutcome).toHaveBeenCalledWith(run, 'COMPLETED_WITH_ITEM_ERRORS', 1);
  });

  it('completes a run whose only rows left out are ones nothing of ours holds, since a known left-out row is no failed one', async () => {
    const { move, ledger } = setup();

    await expect(ledger.completeRun(createSyncRun(), STARTED_AT, write(1, [notMatched]))).resolves.toEqual({ done: 1, failed: 0 });

    expect(move).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ move: SYNC_RUN_COMPLETE, errorCount: 0 }));
  });

  it('fails a run not one of whose rows could be used, naming the first one\'s error, and checks its event for nothing', async () => {
    const { move, findings, ledger } = setup();
    const run = createSyncRun();

    await expect(ledger.recordFeedRun(run, STARTED_AT, createJob({ usedRows: 0, writeDiagnostics: summarizeSyncWriteRows([failedRow('g1'), failedRow('g2')]) }))).resolves.toEqual({ done: 0, failed: 2 });

    expect(move).toHaveBeenCalledWith(run.id, expect.objectContaining({ move: SYNC_RUN_FAIL, errorCount: 2, errorMessage: 'Not one of the 2 rows the provider sent could be used, the first: strokes: not a number' }));
    expect(findings.checkRunOutcome).toHaveBeenCalledWith(run, 'FAILED');
    expect(findings.checkEvent).not.toHaveBeenCalled();
  });

  it('keeps only so many failed rows, each with its error cut, while the run\'s error count says how many there were', async () => {
    const { move, ledger } = setup();
    const many = Array.from({ length: ITEM_ERRORS_KEPT + 5 }, (_, index) => failedRow(`g${String(index)}`, 'x'.repeat(ITEM_ERROR_TEXT_KEPT + 50)));

    await ledger.completeRun(createSyncRun(), STARTED_AT, write(1, many));

    const [, written] = move.mock.calls[0];
    const { rows } = z.object({ writeDiagnostics: z.object({ rows: z.array(z.object({ error: z.string() })) }) }).parse(written.details).writeDiagnostics;
    expect([written.errorCount, rows.length, rows[0].error.length]).toEqual([ITEM_ERRORS_KEPT + 5, ITEM_ERRORS_KEPT, ITEM_ERROR_TEXT_KEPT]);
  });
});
