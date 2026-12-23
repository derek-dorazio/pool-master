/**
 * The Findings read (#3309): one list over the sync findings and the jobs that failed for good and
 * need a root admin, in the one order, and the one count of what needs action, each league's share
 * and the failed jobs about no league.
 */
import { expect } from '@jest/globals';
import {
  BackgroundJobStatus,
  BackgroundJobType,
  FindingsRowSource,
  JobTrigger,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  type BackgroundJob,
  type ProviderSyncFinding,
} from '@poolmaster/shared/domain';
import { FindingsService } from '../../../packages/core-api/src/modules/ingestion/findings/findings-service';
import type { ActivityJob } from '../../../packages/core-api/src/modules/activity/activity-service';
import type { ProviderSyncFindingView } from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';

const NOW = new Date('2027-03-01T12:00:00Z');
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

function finding(id: string, severity: ProviderSyncFindingSeverity, lastSeenAt: Date, status: ProviderSyncFindingStatus = ProviderSyncFindingStatus.OPEN): ProviderSyncFindingView {
  return { finding: { id, severity, status, lastSeenAt } as ProviderSyncFinding, actions: [], kickoffGame: null, slotStart: null, resettleQueuedAt: null };
}

function failure(id: string, failedAt: Date, sportLeague: { id: string; name: string } | null): ActivityJob {
  const job: BackgroundJob = { id, type: BackgroundJobType.SETTLE_CONTEST, payload: {}, status: BackgroundJobStatus.FAILED, runAt: failedAt, attempts: 3, trigger: JobTrigger.SYSTEM, createdAt: failedAt, completedAt: failedAt };
  return { job, syncRunIds: [], sportLeague, sportEvent: null, canRetry: true, canClose: true };
}

function service(findings: ProviderSyncFindingView[], failures: ActivityJob[], counts = { total: 0, sportLeagues: [] as { sportLeagueId: string; count: number }[] }) {
  return new FindingsService({
    syncFindings: { list: async () => findings, countNeedingAction: async () => counts },
    failedJobs: {
      listOpenFailures: async () => failures,
      // The count by league that ActivityService reads without the jobs whole, as these failures give it.
      countOpenFailuresByLeague: async () => failures.map((each) => ({ sportLeagueId: each.sportLeague?.id ?? null, count: 1 })),
    },
  });
}

describe('FindingsService', () => {
  it('lists sync findings and failed jobs in one order: errors first, a failed job as an error needing action, then warnings and information, each most recently seen first', async () => {
    const rows = await service(
      [finding('warning', ProviderSyncFindingSeverity.WARNING, minutesAgo(1)), finding('old-error', ProviderSyncFindingSeverity.ERROR, minutesAgo(30)), finding('info', ProviderSyncFindingSeverity.INFO, minutesAgo(0))],
      [failure('job', minutesAgo(10), null)],
    ).list();

    expect(rows.map((row) => [row.source, row.source === FindingsRowSource.FAILED_JOB ? row.failedJob.job.id : row.finding.finding.id, row.severity, row.needsAction])).toEqual([
      [FindingsRowSource.FAILED_JOB, 'job', ProviderSyncFindingSeverity.ERROR, true],
      [FindingsRowSource.SYNC_FINDING, 'old-error', ProviderSyncFindingSeverity.ERROR, true],
      [FindingsRowSource.SYNC_FINDING, 'warning', ProviderSyncFindingSeverity.WARNING, true],
      [FindingsRowSource.SYNC_FINDING, 'info', ProviderSyncFindingSeverity.INFO, false],
    ]);
  });

  it('counts every open failed job as needing action: in its league\'s share when it is about one, apart when it is about none, and in the total either way', async () => {
    const counts = await service([], [failure('a', NOW, { id: 'league-1', name: 'NFL' }), failure('b', NOW, { id: 'league-2', name: 'NBA' }), failure('c', NOW, null)], {
      total: 3, sportLeagues: [{ sportLeagueId: 'league-1', count: 3 }],
    }).countNeedingAction();

    expect(counts).toEqual({ total: 6, sportLeagues: [{ sportLeagueId: 'league-1', count: 4 }, { sportLeagueId: 'league-2', count: 1 }], withoutSportLeague: 1 });
  });
});
