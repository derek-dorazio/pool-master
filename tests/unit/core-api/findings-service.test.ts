/**
 * The Findings read (#3309): one list over the sync findings and the jobs that failed for good and
 * need a root admin, in the one order, and the one count of what needs action, each league's share
 * and the failed jobs about no league.
 */
import { expect } from '@jest/globals';
import {
  JobStartedAs,
  AdminOverrideFact,
  AdminOverrideSubject,
  BackgroundJobStatus,
  BackgroundJobType,
  EmailTemplateKey,
  FindingsRowSource,
  JobTrigger,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  type BackgroundJob,
  type ProviderSyncFinding,
} from '@poolmaster/shared/domain';
import { FindingsService } from '../../../packages/core-api/src/modules/ingestion/findings/findings-service';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import type { ActivityJob } from '../../../packages/core-api/src/modules/activity/activity-service';
import type { FailedEmailKind } from '@poolmaster/shared/db';
import type { ProviderSyncFindingView } from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';

const NOW = new Date('2027-03-01T12:00:00Z');
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

function finding(id: string, severity: ProviderSyncFindingSeverity, lastSeenAt: Date, status: ProviderSyncFindingStatus = ProviderSyncFindingStatus.OPEN): ProviderSyncFindingView {
  return { finding: { id, severity, status, lastSeenAt, adminOverride: null, sportLeague: { id: 'league-1', name: 'Tour' }, sportEvent: null } as ProviderSyncFinding, actions: [], kickoffGame: null, slotStart: null, resettleQueuedAt: null };
}

function failure(id: string, failedAt: Date, sportLeague: { id: string; name: string } | null, status: BackgroundJobStatus = BackgroundJobStatus.FAILED): ActivityJob {
  const job: BackgroundJob = { id, type: BackgroundJobType.SETTLE_GAME_CONTEST, payload: {}, status, runAt: failedAt, attempts: 3, itemErrorCount: 0, trigger: JobTrigger.SYSTEM, startedAs: JobStartedAs.FOLLOW_UP, createdAt: failedAt, completedAt: failedAt };
  return { job, kind: backgroundJobTypeDefinitions.definitionOf(job.type).kind, syncRunIds: [], sportLeague, sportEvent: null, waitingUntil: null, canRetry: true, canClose: true };
}

function service(findings: ProviderSyncFindingView[], failures: ActivityJob[], counts = { total: 0, sportLeagues: [] as { sportLeagueId: string; count: number }[] }, failedEmails: FailedEmailKind[] = []) {
  return new FindingsService({
    syncFindings: { list: async () => findings, countNeedingAction: async () => counts },
    failedJobs: {
      listOpenFailures: async () => failures,
      // The count by league that ActivityService reads without the jobs whole, as these failures give it.
      countOpenFailuresByLeague: async () => failures.map((each) => ({ sportLeagueId: each.sportLeague?.id ?? null, count: 1 })),
    },
    failedEmails: { findKindsWithOpenFailure: async () => failedEmails, countKindsWithOpenFailure: async () => failedEmails.length },
  });
}

/** A finding about an override of a fact of one row. */
function aboutOverride(id: string, severity: ProviderSyncFindingSeverity, lastSeenAt: Date, fact: AdminOverrideFact, subjectId: string, status: ProviderSyncFindingStatus = ProviderSyncFindingStatus.OPEN): ProviderSyncFindingView {
  const view = finding(id, severity, lastSeenAt, status);
  return { ...view, finding: { ...view.finding, adminOverride: { id: `override-${id}`, fact, subjectId } } };
}

describe('FindingsService', () => {
  it('lists the findings about the overrides of one row as one row, however many of its facts have findings, at its most serious finding\'s severity and latest sighting, needing action while any does, and another row\'s apart (#3284 slices 7+8)', async () => {
    const rows = await service([
      aboutOverride('side-periods', ProviderSyncFindingSeverity.WARNING, minutesAgo(20), AdminOverrideFact.GAME_PERIOD_SCORES, 'side-1'),
      finding('other', ProviderSyncFindingSeverity.WARNING, minutesAgo(10)),
      aboutOverride('side-final', ProviderSyncFindingSeverity.INFO, minutesAgo(5), AdminOverrideFact.GAME_SIDE_SCORE, 'side-1'),
      aboutOverride('other-side', ProviderSyncFindingSeverity.INFO, minutesAgo(1), AdminOverrideFact.GAME_SIDE_SCORE, 'side-2'),
    ], []).list();

    expect(rows.map((row) => [
      row.source,
      row.source === FindingsRowSource.ADMIN_OVERRIDE_ROW ? [row.overrideRow.subject, row.overrideRow.findings.map((view) => view.finding.id)] : row.source === FindingsRowSource.SYNC_FINDING ? row.finding.finding.id : null,
      row.severity,
      row.needsAction,
      row.at,
    ])).toEqual([
      [FindingsRowSource.ADMIN_OVERRIDE_ROW, [{ subject: AdminOverrideSubject.GAME_SIDE, subjectId: 'side-1' }, ['side-periods', 'side-final']], ProviderSyncFindingSeverity.WARNING, true, minutesAgo(5)],
      [FindingsRowSource.SYNC_FINDING, 'other', ProviderSyncFindingSeverity.WARNING, true, minutesAgo(10)],
      [FindingsRowSource.ADMIN_OVERRIDE_ROW, [{ subject: AdminOverrideSubject.GAME_SIDE, subjectId: 'side-2' }, ['other-side']], ProviderSyncFindingSeverity.INFO, false, minutesAgo(1)],
    ]);
  });

  it('lists sync findings and failed jobs in one order: errors first, a failed job as an error and one that ended with failed items as a warning, each needing action, then information, each most recently seen first', async () => {
    const rows = await service(
      [finding('warning', ProviderSyncFindingSeverity.WARNING, minutesAgo(1)), finding('old-error', ProviderSyncFindingSeverity.ERROR, minutesAgo(30)), finding('info', ProviderSyncFindingSeverity.INFO, minutesAgo(0))],
      [failure('job', minutesAgo(10), null), failure('partly', minutesAgo(5), null, BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS)],
    ).list();

    expect(rows.map((row) => [row.source, row.source === FindingsRowSource.FAILED_JOB ? row.failedJob.job.id : row.source === FindingsRowSource.SYNC_FINDING ? row.finding.finding.id : null, row.severity, row.needsAction])).toEqual([
      [FindingsRowSource.FAILED_JOB, 'job', ProviderSyncFindingSeverity.ERROR, true],
      [FindingsRowSource.SYNC_FINDING, 'old-error', ProviderSyncFindingSeverity.ERROR, true],
      [FindingsRowSource.SYNC_FINDING, 'warning', ProviderSyncFindingSeverity.WARNING, true],
      [FindingsRowSource.FAILED_JOB, 'partly', ProviderSyncFindingSeverity.WARNING, true],
      [FindingsRowSource.SYNC_FINDING, 'info', ProviderSyncFindingSeverity.INFO, false],
    ]);
  });

  it('lists a row of overrides under its open finding and that one\'s severity, not under a more serious one already resolved', async () => {
    const rows = await service([
      aboutOverride('closed', ProviderSyncFindingSeverity.WARNING, minutesAgo(1), AdminOverrideFact.GAME_PERIOD_SCORES, 'side-1', ProviderSyncFindingStatus.RESOLVED),
      aboutOverride('still-open', ProviderSyncFindingSeverity.INFO, minutesAgo(2), AdminOverrideFact.GAME_SIDE_SCORE, 'side-1'),
      aboutOverride('all-closed', ProviderSyncFindingSeverity.WARNING, minutesAgo(3), AdminOverrideFact.GAME_SIDE_SCORE, 'side-2', ProviderSyncFindingStatus.WAIVED),
    ], []).list();

    expect(rows.map((row) => [row.severity, row.status, row.needsAction, row.at, row.source === FindingsRowSource.ADMIN_OVERRIDE_ROW ? row.overrideRow.findings.map((view) => view.finding.id) : null])).toEqual([
      [ProviderSyncFindingSeverity.WARNING, ProviderSyncFindingStatus.WAIVED, false, minutesAgo(3), ['all-closed']],
      [ProviderSyncFindingSeverity.INFO, ProviderSyncFindingStatus.OPEN, false, minutesAgo(1), ['still-open', 'closed']],
    ]);
  });

  it('gives every row an id of its own, a status and what it is about: the finding\'s, the row the overrides hang on, the failed job\'s and the kind of email', async () => {
    const sportLeague = { id: 'league-2', name: 'NBA' };
    const email: FailedEmailKind = { templateKey: EmailTemplateKey.CONTEST_RESULTS, failedCount: 1, newestQueuedAt: minutesAgo(5), newestError: null };
    const rows = await service([
      aboutOverride('closed-first', ProviderSyncFindingSeverity.WARNING, minutesAgo(1), AdminOverrideFact.GAME_PERIOD_SCORES, 'side-1', ProviderSyncFindingStatus.RESOLVED),
      aboutOverride('still-open', ProviderSyncFindingSeverity.INFO, minutesAgo(2), AdminOverrideFact.GAME_SIDE_SCORE, 'side-1'),
      finding('waived', ProviderSyncFindingSeverity.INFO, minutesAgo(3), ProviderSyncFindingStatus.WAIVED),
    ], [failure('job', minutesAgo(4), sportLeague)], undefined, [email]).list();

    expect(rows.map((row) => [row.rowId, row.status, row.sportLeague?.id ?? null])).toEqual([
      ['job', ProviderSyncFindingStatus.OPEN, 'league-2'],
      [EmailTemplateKey.CONTEST_RESULTS, ProviderSyncFindingStatus.OPEN, null],
      ['side-1', ProviderSyncFindingStatus.OPEN, 'league-1'],
      ['waived', ProviderSyncFindingStatus.WAIVED, 'league-1'],
    ]);
  });

  it('counts every open failed job as needing action: in its league\'s share when it is about one, apart when it is about none, and in the total either way', async () => {
    const counts = await service([], [failure('a', NOW, { id: 'league-1', name: 'NFL' }), failure('b', NOW, { id: 'league-2', name: 'NBA' }), failure('c', NOW, null)], {
      total: 3, sportLeagues: [{ sportLeagueId: 'league-1', count: 3 }],
    }).countNeedingAction();

    expect(counts).toEqual({ total: 6, sportLeagues: [{ sportLeagueId: 'league-1', count: 4 }, { sportLeagueId: 'league-2', count: 1 }], withoutSportLeague: 1 });
  });

  it('lists each kind of email we failed to send as one ERROR row needing action, among the errors by when the newest failed email was queued, and counts it under no league', async () => {
    const results: FailedEmailKind = { templateKey: EmailTemplateKey.CONTEST_RESULTS, failedCount: 200, newestQueuedAt: minutesAgo(5), newestError: 'Access denied' };
    const findings = service(
      [finding('newer-error', ProviderSyncFindingSeverity.ERROR, minutesAgo(1)), finding('warning', ProviderSyncFindingSeverity.WARNING, minutesAgo(2))],
      [failure('older-job', minutesAgo(10), { id: 'league-1', name: 'Tour' })],
      { total: 2, sportLeagues: [{ sportLeagueId: 'league-1', count: 2 }] },
      [results],
    );

    const rows = await findings.list();

    expect(rows.map((row) => [row.source, row.severity, row.needsAction, row.at])).toEqual([
      [FindingsRowSource.SYNC_FINDING, ProviderSyncFindingSeverity.ERROR, true, minutesAgo(1)],
      [FindingsRowSource.FAILED_EMAIL, ProviderSyncFindingSeverity.ERROR, true, minutesAgo(5)],
      [FindingsRowSource.FAILED_JOB, ProviderSyncFindingSeverity.ERROR, true, minutesAgo(10)],
      [FindingsRowSource.SYNC_FINDING, ProviderSyncFindingSeverity.WARNING, true, minutesAgo(2)],
    ]);
    expect(rows.flatMap((row) => (row.source === FindingsRowSource.FAILED_EMAIL ? [row.failedEmail] : []))).toEqual([results]);
    expect(await findings.countNeedingAction()).toEqual({ total: 4, sportLeagues: [{ sportLeagueId: 'league-1', count: 3 }], withoutSportLeague: 1 });
  });
});
