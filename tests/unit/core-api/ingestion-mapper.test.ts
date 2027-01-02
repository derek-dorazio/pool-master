/**
 * Unit tests for the ingestion mappers. pool-master-5h3 made the manual event sync
 * (`submitEventSync` since #205) and the events module's `refreshEventParticipants` share one
 * ProviderManualSyncSubmissionResult -> DTO transform.
 */
import { SCHEDULED_SCORES_RUN } from '../../support/sync-run-fixtures';
import {
  toProviderManualSyncSubmissionResponse,
  toProviderSummaryDto,
  toProviderSyncRunDetailDto,
} from '../../../packages/core-api/src/mappers/ingestion.mapper';
import type { ProviderManualSyncSubmissionResult } from '../../../packages/core-api/src/modules/ingestion/ingestion-service';
import { ProviderCode, ProviderSyncKind, ProviderSyncRunStatus, ProviderSyncStart, ProviderWebhookEventSet, Sport, SyncWriteDisposition, SyncWriteSubject, type ProviderLeagueSettings, type ProviderSettings, type ProviderSyncRun } from '@poolmaster/shared/domain';
import { balldontlieTestProvider } from '../../support/balldontlie-provider-rows';

function buildRun(overrides: Partial<ProviderSyncRun> = {}): ProviderSyncRun {
  return {
    id: 'run-1',
    providerId: 'provider-row-1',
    providerCode: ProviderCode.TEST_DATA,
    providerName: 'Mock contest feed',
    sport: Sport.GOLF,
    eventId: 'event-1',
    ...SCHEDULED_SCORES_RUN,
    status: ProviderSyncRunStatus.SUBMITTED,
    startedAt: null,
    completedAt: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    outcomeCode: null,
    errorMessage: null,
    stats: {},
    changedCount: null,
    errorCount: 0,
    ...overrides,
  };
}

describe('toProviderSyncRunDetailDto run fields', () => {
  it('serializes dates to ISO strings, names the run\'s provider, passes its outcome columns and null start/completed through', () => {
    expect(toProviderSyncRunDetailDto({ ...buildRun(), details: null })).toEqual({
      id: 'run-1',
      providerId: 'provider-row-1',
      providerName: 'Mock contest feed',
      sport: 'GOLF',
      eventId: 'event-1',
      kind: 'SCORES',
      trigger: 'SCHEDULE',
      sportLeagueId: null,
      sportEventId: null,
      backgroundJobId: null,
      status: 'SUBMITTED',
      startedAt: null,
      completedAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      outcomeCode: null,
      errorMessage: null,
      stats: {},
      changedCount: null,
      errorCount: 0,
      details: null,
    });
  });

  it('pool-master-5h3 serializes startedAt/completedAt when present', () => {
    const run = buildRun({
      startedAt: new Date('2026-01-01T00:01:00Z'),
      completedAt: new Date('2026-01-01T00:02:00Z'),
    });

    const dto = toProviderSyncRunDetailDto({ ...run, details: null });

    expect(dto.startedAt).toBe('2026-01-01T00:01:00.000Z');
    expect(dto.completedAt).toBe('2026-01-01T00:02:00.000Z');
  });
});

describe('toProviderManualSyncSubmissionResponse', () => {
  it('pool-master-5h3 maps the submission result and every run in it', () => {
    const result: ProviderManualSyncSubmissionResult = {
      sport: Sport.GOLF,
      eventId: 'event-1',
      requestedKinds: ['FIELD'],
      submittedAt: new Date('2026-01-01T00:00:00Z'),
      syncRuns: [buildRun(), buildRun({ id: 'run-2' })],
    };

    const response = toProviderManualSyncSubmissionResponse(result);

    expect(response.submittedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(response.syncRuns.map((run: { id: string }) => run.id)).toEqual(['run-1', 'run-2']);
  });
});

describe('the provider, unmapped participant and provider event mappers', () => {
  const AT = new Date('2026-04-09T12:00:00.000Z');
  const provider: Parameters<typeof toProviderSummaryDto>[0] = {
    providerCode: ProviderCode.BALLDONTLIE,
    providerName: 'Feed',
    status: 'HEALTHY',
    errorRate: 0,
    lastEventAt: AT,
    activeEventCount: 2,
    requestsPerMinute: 600,
    webhooksEnabled: true,
    syncedSportLeagueCount: 16,
    rateLimitedJobsLast24h: 3,
    settings: { ...balldontlieTestProvider(), webhookSecretSet: true },
  };

  it('sends a provider\'s request rate, webhook switch, synced sport league count and rate-limited job count as they are', () => {
    expect(toProviderSummaryDto(provider)).toMatchObject({ requestsPerMinute: 600, webhooksEnabled: true, syncedSportLeagueCount: 16, rateLimitedJobsLast24h: 3 });
  });

  it('sends a provider\'s stored settings and leagues with whether its webhook secret is set', () => {
    const league: ProviderLeagueSettings = { id: 'pl-1', providerId: 'prov-1', code: 'nfl', name: 'NFL', sport: Sport.FOOTBALL, webhookEventSet: ProviderWebhookEventSet.GAME_PERIODS, quietAfterMinutes: 30, typicalGameMinutes: 200, statCorrectionHours: 72, loadExpectations: [{ syncKind: ProviderSyncKind.SCORES, expectedGapMinutes: 15 }], isEnabled: true, listsPlayers: true, pollRankCount: null };
    const settings: ProviderSettings & { webhookSecretSet: boolean } = {
      id: 'prov-1', code: ProviderCode.BALLDONTLIE, name: 'BALLDONTLIE', syncStart: ProviderSyncStart.SCHEDULED,
      connection: { baseUrl: 'https://api.example.test', requestsPerMinute: 5, webhookPollMinutes: 10, webhookRoundPollMinutes: 5 }, webhooksEnabled: true,
      hasPlayerStats: true, namesOurKeys: false, isEnabled: true, leagues: [league], webhookSecretSet: false,
    };
    const dto = toProviderSummaryDto({ ...provider, settings });
    expect(dto.settings).toEqual({ ...settings, leagues: [{ id: 'pl-1', code: 'nfl', name: 'NFL', sport: Sport.FOOTBALL, webhookEventSet: 'GAME_PERIODS', quietAfterMinutes: 30, typicalGameMinutes: 200, statCorrectionHours: 72, loadExpectations: [{ syncKind: 'SCORES', expectedGapMinutes: 15 }], isEnabled: true, pollRankCount: null }] });
  });

  it('sends a provider\'s last event time as ISO, and a provider that has sent none as null', () => {
    expect(toProviderSummaryDto(provider).lastEventAt).toBe(AT.toISOString());
    expect(toProviderSummaryDto({ ...provider, lastEventAt: null }).lastEventAt).toBeNull();
  });

  it('sends a run\'s stored details alongside the run', () => {
    const details: Record<string, unknown> = { warnings: ['late'] };

    expect(toProviderSyncRunDetailDto({ ...buildRun(), details })).toEqual(expect.objectContaining({ id: 'run-1', details }));
  });

  it('gives each change row its place in the run\'s stored list, whatever else the rows share', () => {
    const row = { entityType: SyncWriteSubject.SPORT_LEAGUE_PARTICIPANT, disposition: SyncWriteDisposition.CREATED, name: 'J. Smith' };
    const summary = { total: 2, unchanged: 0, created: 2, updated: 0, deleted: 0 };

    const { details } = toProviderSyncRunDetailDto({ ...buildRun(), details: { writeDiagnostics: { summary, rows: [row, row] } } });

    expect(details?.writeDiagnostics).toEqual({ summary, rows: [{ ...row, position: 0 }, { ...row, position: 1 }] });
  });
});
