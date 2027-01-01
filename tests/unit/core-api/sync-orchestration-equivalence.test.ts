/**
 * pool-master-rop.68.2.6 — scheduled/manual sync equivalence coverage.
 *
 * These tests prove that equivalent scheduled and manual sync requests persist
 * the same provider_sync_runs outcome and diagnostics: who asked is the run's trigger, not part
 * of what it records.
 */

import { JobTrigger, Sport, type ProviderSyncRun, ProviderCode } from '@poolmaster/shared/domain';
import { executeFeedRun } from '../../support/fetch-then-write';
import type { ProviderSyncRunRepository } from '@poolmaster/shared/db';
import { ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { SyncOrchestrator } from '../../../packages/core-api/src/modules/ingestion/core/sync-orchestrator';
import type { IngestionJobRecord } from '../../../packages/core-api/src/modules/ingestion/core/event-feed-sync';
import type { EventSyncKind, NormalizedSyncRequest } from '../../../packages/core-api/src/modules/ingestion/core/sync-orchestrator';
import { TEST_PROVIDER_ROWS } from '../../support/balldontlie-provider-rows';
import { emptySyncWriteDiagnostics } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import { syncWriteDispositionDefinitions } from '../../../packages/core-api/src/composition/definitions';

function createLedgerStore() {
  const rows = new Map<string, ProviderSyncRun>();
  const details = new Map<string, Record<string, unknown>>();
  let nextId = 1;

  const syncRuns: ProviderSyncRunRepository = {
    create: jest.fn(async (input) => {
      const { providerCode, ...rest } = input;
      const row: ProviderSyncRun = {
        ...rest,
        providerId: TEST_PROVIDER_ROWS[providerCode].id,
        providerCode,
        providerName: TEST_PROVIDER_ROWS[providerCode].name,
        sport: null,
        eventId: null,
        id: `sync-run-${nextId}`,
        createdAt: input.createdAt ?? new Date(),
      };
      nextId += 1;
      rows.set(row.id, row);
      return row;
    }),
    move: jest.fn(async (id, update) => {
      const current = rows.get(id);
      if (!current) {
        throw new Error(`Missing sync run ${id}`);
      }
      rows.set(id, {
        ...current,
        status: update.move.to,
        startedAt: update.startedAt ?? current.startedAt,
        completedAt: update.completedAt ?? current.completedAt,
        outcomeCode: update.outcomeCode,
        errorMessage: update.errorMessage,
        stats: update.stats,
        changedCount: update.changedCount,
        errorCount: update.errorCount,
      });
      if (update.details) details.set(id, update.details);
      return true;
    }),
    findById: jest.fn(), createWithJob: jest.fn(), findManyByIds: jest.fn(), findScoresLastChanged: jest.fn(), findLatestOfLeague: jest.fn(), findLatestOfEvents: jest.fn(), findByBackgroundJobIds: jest.fn(), findSubmittedOfJob: jest.fn(), findInProgressOfJob: jest.fn(), clearDetailsBatchSubmittedBefore: jest.fn(), deleteBatchSubmittedBefore: jest.fn(), countFinishedByProvider: jest.fn(), failInterrupted: jest.fn(),
  };

  return {
    ledger: new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => new Date()),
    rowFor: (syncRun: ProviderSyncRun) => {
      const row = rows.get(syncRun.id);
      if (!row) {
        throw new Error(`Missing sync run ${syncRun.id}`);
      }
      return row;
    },
    detailsFor: (syncRun: ProviderSyncRun) => details.get(syncRun.id) ?? {},
  };
}

function createOrchestrator(now: Date) {
  return new SyncOrchestrator({ now: () => now });
}

function createEventRequest(input: {
  source: 'SCHEDULED' | 'MANUAL';
  kind: 'FIELD' | 'SCORES';
  now: Date;
}): NormalizedSyncRequest {
  const actor = input.source === 'SCHEDULED'
    ? { type: 'SYSTEM', name: 'scheduler' } as const
    : { type: 'ROOT_ADMIN', userId: 'root-admin-1', email: 'admin@example.com' } as const;
  return createOrchestrator(input.now).normalizeRequest({
    source: input.source,
    actor,
    scope: {
      type: 'EVENT',
      sport: Sport.GOLF,
      providerCode: ProviderCode.BALLDONTLIE,
      eventId: 'event-1',
      kinds: [input.kind],
    },
  });
}

function createJob(input: {
  jobType: IngestionJobRecord['jobType'];
  kind: EventSyncKind;
  eventId: string;
  status?: IngestionJobRecord['status'];
  recordsProcessed: number;
  errors?: number;
  warnings?: IngestionJobRecord['warnings'];
  stats?: Record<string, number>;
}): IngestionJobRecord {
  return {
    jobType: input.jobType,
    providerCode: ProviderCode.BALLDONTLIE,
    sport: Sport.GOLF,
    eventExternalId: input.eventId,
    status: input.status ?? 'COMPLETED',
    usedRows: input.recordsProcessed,
    writeDiagnostics: emptySyncWriteDiagnostics(),
    startedAt: new Date('2026-05-30T12:00:01.000Z'),
    completedAt: new Date('2026-05-30T12:00:02.000Z'),
    recordsProcessed: input.recordsProcessed,
    errors: input.errors ?? 0,
    errorLog: input.status === 'FAILED'
      ? [{ error: 'Provider returned no live scores', at: new Date('2026-05-30T12:00:02.000Z') }]
      : [],
    providerPayload: {
      rawCaptured: true,
      rawTruncated: false,
      raw: [{
        operation: 'balldontlie.request',
        path: `/v1/test/${input.kind}`,
        capturedAt: '2026-05-30T12:00:02.000Z',
        raw: { kind: input.kind },
      }],
    },
    stats: input.stats,
    warnings: input.warnings ?? [],
  };
}

/** The payload as it reads back once stored as JSON (dates become strings). */
function clonePayload(payload: unknown): unknown {
  return JSON.parse(JSON.stringify(payload));
}

async function runAndReadPayload(input: {
  normalizedRequest: NormalizedSyncRequest;
  job: IngestionJobRecord;
}): Promise<unknown> {
  const { ledger, rowFor, detailsFor } = createLedgerStore();
  const syncRuns = await ledger.createSubmissions({
    normalizedRequest: input.normalizedRequest,
    providerCode: ProviderCode.BALLDONTLIE,
    submittedAt: new Date('2026-05-30T12:00:00.000Z'),
    trigger: JobTrigger.SCHEDULE,
    sportEventId: 'sport-event-1',
    sportLeagueId: 'sport-league-1',
  });
  const syncRun = syncRuns.at(0);
  if (!syncRun) {
    throw new Error('Expected a sync run to be created.');
  }

  await executeFeedRun(ledger, syncRun, async () => input.job);
  const { outcomeCode, errorMessage, stats, changedCount, errorCount } = rowFor(syncRun);
  return { outcomeCode, errorMessage, stats, changedCount, errorCount, ...detailsFor(syncRun) };
}

describe('sync orchestration equivalence', () => {
  it('records the same outcome and diagnostics for equivalent scheduled and manual field syncs', async () => {
    const now = new Date('2026-05-30T12:00:00.000Z');
    const job = createJob({
      jobType: 'EVENT_PARTICIPANTS_SYNC',
      kind: 'FIELD',
      eventId: 'event-1',
      recordsProcessed: 0,
      warnings: [{
        code: 'NO_PROVIDER_PARTICIPANTS',
        reasonCode: null,
        message: 'Provider returned event details with no participants.',
      }],
      stats: {
        providerRecordsReturned: 0,
        eventsHydrated: 1,
        participantsReturned: 0,
      },
    });

    const scheduledPayload = await runAndReadPayload({
      normalizedRequest: createEventRequest({ source: 'SCHEDULED', kind: 'FIELD', now }),
      job,
    });
    const manualPayload = await runAndReadPayload({
      normalizedRequest: createEventRequest({ source: 'MANUAL', kind: 'FIELD', now }),
      job,
    });

    expect(clonePayload(scheduledPayload)).toEqual(clonePayload(manualPayload));
    expect(clonePayload(scheduledPayload)).toMatchObject({
      providerPayload: {
        
        rawCaptured: true,
      },
      stats: {
        providerRecordsReturned: 0,
        eventsHydrated: 1,
        participantsReturned: 0,
      },
    });
  });

  it('records the same failed outcome and diagnostics for equivalent scheduled and manual live-score syncs', async () => {
    const now = new Date('2026-05-30T12:00:00.000Z');
    const job = createJob({
      jobType: 'EVENT_LIVE_SCORES_SYNC',
      kind: 'SCORES',
      eventId: 'event-1',
      status: 'FAILED',
      recordsProcessed: 0,
      errors: 1,
      stats: {
        providerRecordsReturned: 0,
      },
    });

    const scheduledPayload = await runAndReadPayload({
      normalizedRequest: createEventRequest({ source: 'SCHEDULED', kind: 'SCORES', now }),
      job,
    });
    const manualPayload = await runAndReadPayload({
      normalizedRequest: createEventRequest({ source: 'MANUAL', kind: 'SCORES', now }),
      job,
    });

    expect(clonePayload(scheduledPayload)).toEqual(clonePayload(manualPayload));
    expect(clonePayload(scheduledPayload)).toMatchObject({
      outcomeCode: null,
      errorMessage: 'Provider returned no live scores',
      changedCount: null,
      errorCount: 1,
      providerPayload: {
        
        rawCaptured: true,
        raw: [{
          operation: 'balldontlie.request',
          path: '/v1/test/SCORES',
        }],
      },
      jobPayload: {
        jobType: 'EVENT_LIVE_SCORES_SYNC',
        eventExternalId: 'event-1',
        status: 'FAILED',
        recordsProcessed: 0,
        errors: 1,
      },
    });
  });
});
