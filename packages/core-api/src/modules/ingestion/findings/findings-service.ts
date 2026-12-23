/**
 * The Findings read (#3309): one list over the two places a root admin's work comes from, the sync
 * findings and the background jobs that failed for good and need a root admin, in one order, with
 * the one count of what needs action. The findings about the overrides of one of our rows are one
 * row (#3284 slices 7+8), grouped by the one function the count groups them by. Nothing is copied between them: a failed job stays the job's
 * row (`ActivityService.listOpenFailures`), and a sync finding its own.
 */
import {
  compareByEnumOrder,
  FAILED_JOB_FINDING_SEVERITY,
  FindingsRowSource,
  groupFindingsIntoRows,
  providerSyncFindingNeedsAction,
  ProviderSyncFindingSeverityOrder,
  type AdminOverrideSubjectRef,
  type ProviderSyncFindingSeverity,
} from '@poolmaster/shared/domain';
import type { ProviderSyncFindingLeagueCount } from '@poolmaster/shared/db';
import type { ActivityJob, ActivityService } from '../../activity/activity-service';
import type { ProviderSyncFindingService, ProviderSyncFindingView } from './provider-sync-finding-service';

/** One row of the Findings list: a sync finding, or a job that failed for good. */
export type FindingsRow = {
  severity: ProviderSyncFindingSeverity;
  /** Whether it needs a root admin's action now: what Issues and the Findings menu count. */
  needsAction: boolean;
  /** When it was last seen: a finding's last sighting, or when the job failed. */
  at: Date;
} & (
  | { source: typeof FindingsRowSource.SYNC_FINDING; finding: ProviderSyncFindingView }
  | { source: typeof FindingsRowSource.FAILED_JOB; failedJob: ActivityJob }
  | { source: typeof FindingsRowSource.ADMIN_OVERRIDE_ROW; overrideRow: { subject: AdminOverrideSubjectRef; findings: [ProviderSyncFindingView, ...ProviderSyncFindingView[]] } }
);

/** What needs action: the Findings menu's total, each sport league's share, and the failed jobs about no league. */
export interface FindingsNeedingAction {
  total: number;
  sportLeagues: ProviderSyncFindingLeagueCount[];
  /** The open failed jobs about no sport league (a contest's settle, a platform email): in `total`, in no league's count. */
  withoutSportLeague: number;
}

export class FindingsService {
  constructor(private readonly deps: {
    syncFindings: Pick<ProviderSyncFindingService, 'list' | 'countNeedingAction'>;
    failedJobs: Pick<ActivityService, 'listOpenFailures' | 'countOpenFailuresByLeague'>;
  }) {}

  /**
   * Every row, most serious first by the severity's declared order, then most recently seen first.
   * A row of a row's overrides takes its most serious finding's severity and its latest sighting,
   * and needs action while any of its findings does; its findings keep the list's order.
   */
  async list(): Promise<FindingsRow[]> {
    const [findings, failures] = await Promise.all([this.deps.syncFindings.list(), this.deps.failedJobs.listOpenFailures()]);
    const grouped = groupFindingsIntoRows(findings.map((view) => ({ view, adminOverride: view.finding.adminOverride })));
    const rows: FindingsRow[] = [
      ...grouped.map(({ overrideRow, findings: [first, ...rest] }): FindingsRow => {
        if (overrideRow === null) {
          const { view } = first;
          return { source: FindingsRowSource.SYNC_FINDING, severity: view.finding.severity, needsAction: providerSyncFindingNeedsAction(view.finding), at: view.finding.lastSeenAt, finding: view };
        }
        const views: [ProviderSyncFindingView, ...ProviderSyncFindingView[]] = [first.view, ...rest.map(({ view }) => view)];
        return {
          source: FindingsRowSource.ADMIN_OVERRIDE_ROW,
          // The list is most serious first, so the row's first finding is its most serious.
          severity: first.view.finding.severity,
          needsAction: views.some((view) => providerSyncFindingNeedsAction(view.finding)),
          at: new Date(Math.max(...views.map((view) => view.finding.lastSeenAt.getTime()))),
          overrideRow: { subject: overrideRow, findings: views },
        };
      }),
      ...failures.map((failure): FindingsRow => ({
        source: FindingsRowSource.FAILED_JOB, severity: FAILED_JOB_FINDING_SEVERITY, needsAction: true, at: failure.job.completedAt ?? failure.job.createdAt, failedJob: failure,
      })),
    ];
    const bySeverity = compareByEnumOrder(ProviderSyncFindingSeverityOrder);
    return rows.sort((left, right) => bySeverity(left.severity, right.severity) || right.at.getTime() - left.at.getTime());
  }

  /** What needs action now: the open sync findings of a severity that does, and every open failed job. */
  async countNeedingAction(): Promise<FindingsNeedingAction> {
    const [findings, failures] = await Promise.all([this.deps.syncFindings.countNeedingAction(), this.deps.failedJobs.countOpenFailuresByLeague()]);
    const byLeague = new Map(findings.sportLeagues.map((league) => [league.sportLeagueId, league.count]));
    let withoutSportLeague = 0;
    for (const failure of failures) {
      if (failure.sportLeagueId === null) withoutSportLeague += failure.count;
      else byLeague.set(failure.sportLeagueId, (byLeague.get(failure.sportLeagueId) ?? 0) + failure.count);
    }
    const sportLeagues = [...byLeague].map(([sportLeagueId, count]) => ({ sportLeagueId, count })).sort((left, right) => left.sportLeagueId.localeCompare(right.sportLeagueId));
    return { total: findings.total + failures.reduce((sum, failure) => sum + failure.count, 0), sportLeagues, withoutSportLeague };
  }
}
