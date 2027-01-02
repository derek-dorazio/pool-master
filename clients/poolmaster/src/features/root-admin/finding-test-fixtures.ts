import type { ActivityJobDto, ProviderSyncFindingDto } from '@/lib/api';
import type { FindingsRow } from './findings-row-text';

/** An open unmapped golfer of the PGA TOUR, as the API answers a sync finding, with what a test changes. */
export function findingFixture(overrides: Partial<ProviderSyncFindingDto> = {}): ProviderSyncFindingDto {
  return {
    id: 'finding-1',
    kind: 'UNMAPPED_PARTICIPANT',
    severity: 'WARNING',
    status: 'OPEN',
    sportLeague: { id: 'pga', name: 'PGA TOUR', sport: 'GOLF', sportUrlSegment: 'golf' },
    sportEvent: null, sportLeagueSeason: null, match: null,
    provider: { id: 'provider-1', name: 'BALLDONTLIE' },
    providerValue: 'golfer-77',
    providerValueName: 'Ludvig Aberg',
    providerSeasonPlace: null,
    syncKind: null,
    participant: null,
    seasonSlot: null,
    cup: null,
    competition: null,
    adminOverride: null,
    reason: null,
    reasonCount: null,
    waiveNote: null,
    firstSeenAt: '2026-11-20T12:00:00.000Z',
    lastSeenAt: '2026-11-23T12:00:00.000Z',
    seenCount: 4,
    statusChangedAt: '2026-11-20T12:00:00.000Z',
    statusChangedBy: null,
    needsAction: true,
    actions: ['MAP_PARTICIPANT', 'RESOLVE', 'WAIVE'],
    kickoffGame: null,
    slotStart: null, resettleQueuedAt: null,
    ...overrides,
  };
}

const NO_SOURCE = { finding: null, overrideRow: null, failedJob: null, failedEmail: null } as const;

/** The Findings row the API answers for one sync finding. */
export function findingRowFixture(overrides: Partial<ProviderSyncFindingDto> = {}): FindingsRow {
  const finding = findingFixture(overrides);
  const { id, lastSeenAt: at, needsAction, severity, sportEvent, sportLeague, status } = finding;
  return { ...NO_SOURCE, source: 'SYNC_FINDING', rowId: id, at, severity, status, needsAction, sportLeague, sportEvent, finding };
}

/** The Findings row of a settling job that failed for good, which can be retried or closed. */
export function failedJobRowFixture(overrides: Partial<ActivityJobDto> = {}): FindingsRow {
  const at = '2026-11-25T12:01:00.000Z';
  const sportLeague = { id: 'nfl', name: 'NFL' };
  const sportEvent = { id: 'event-1', name: 'NFL Week 3', weekName: null };
  const failedJob: ActivityJobDto = {
    id: 'job-1', type: 'SETTLE_SLOT_CONTESTS', kind: 'SETTLEMENT', status: 'FAILED', sportLeagueId: 'nfl', sportEventId: 'event-1', sportLeague, sportEvent,
    attempts: 4, runAt: '2026-11-25T12:00:00.000Z', createdAt: '2026-11-25T12:00:00.000Z', startedAt: '2026-11-25T12:00:00.000Z', completedAt: at,
    lastError: 'Connection reset', trigger: 'SCHEDULE', startedBy: null, durationSeconds: 60, changedCount: null, errorType: null, itemCount: null, itemErrorCount: 0, result: null, syncRunIds: [], waitingUntil: null,
    canRetry: true, canClose: true, closedAt: null,
    ...overrides,
  };
  return { ...NO_SOURCE, source: 'FAILED_JOB', rowId: failedJob.id, at, severity: 'ERROR', status: 'OPEN', needsAction: true, sportLeague, sportEvent, failedJob };
}

/** The Findings row of one kind of email that was not sent. */
export function failedEmailRowFixture(): FindingsRow {
  return {
    ...NO_SOURCE, source: 'FAILED_EMAIL', rowId: 'PASSWORD_RESET', at: '2026-11-26T12:00:00.000Z', severity: 'ERROR', status: 'OPEN', needsAction: true, sportLeague: null, sportEvent: null,
    failedEmail: { templateKey: 'PASSWORD_RESET', failedCount: 3, newestError: 'Mailbox service refused the sender' },
  };
}
