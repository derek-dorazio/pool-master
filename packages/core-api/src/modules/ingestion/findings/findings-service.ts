/**
 * The Findings read (#3309): one list over the three places a root admin's work comes from, the sync
 * findings, the background jobs that failed for good, or finished with failed items (#4495), and need a root admin, and the kinds of system
 * email we failed to send (#4595), in one order, with the one count of what needs action. The findings about the overrides of one of our rows are one
 * row (#3284 slices 7+8), grouped by the one function the count groups them by. Nothing is copied between them: a failed job stays the job's
 * row (`ActivityService.listOpenFailures`), a failed email the outbox's, and a sync finding its own.
 */
import {
  compareByEnumOrder,
  FAILED_EMAIL_FINDING_SEVERITY,
  failedJobFindingSeverity,
  FindingsRowSource,
  groupFindingsIntoRows,
  providerSyncFindingNeedsAction,
  ProviderSyncFindingSeverityOrder,
  ProviderSyncFindingStatus,
  type AdminOverrideSubjectRef,
  type EventNameFields,
  type ProviderSyncFindingSeverity,
} from '@poolmaster/shared/domain';
import type { EmailMessageRepository, FailedEmailKind, ProviderSyncFindingLeagueCount } from '@poolmaster/shared/db';
import type { ActivityJob, ActivityService } from '../../activity/activity-service';
import type { ProviderSyncFindingService, ProviderSyncFindingView } from './provider-sync-finding-service';

/** One row of the Findings list: a sync finding, a job that failed for good or finished with failed items, or a kind of email we failed to send. */
export type FindingsRow = {
  /** The list's key, unique within one answer: the finding's id, the job's, the id of the row the overrides hang on, or the kind of email. */
  rowId: string;
  /** Where it stands on this list: a finding's own status. A failed job or kind of failed email is listed only while it is open. */
  status: ProviderSyncFindingStatus;
  /** The sport league it is about; null for a job about none, and for email. */
  sportLeague: { id: string; name: string } | null;
  /** The event it is about; null when it names none. */
  sportEvent: ({ id: string } & EventNameFields) | null;
  severity: ProviderSyncFindingSeverity;
  /** Whether it needs a root admin's action now: what Issues and the Findings menu count. */
  needsAction: boolean;
  /** When it was last seen: a finding's last sighting, when the job failed, or when the newest failed email was queued. */
  at: Date;
} & (
  | { source: typeof FindingsRowSource.SYNC_FINDING; finding: ProviderSyncFindingView }
  | { source: typeof FindingsRowSource.FAILED_JOB; failedJob: ActivityJob }
  | { source: typeof FindingsRowSource.FAILED_EMAIL; failedEmail: FailedEmailKind }
  | { source: typeof FindingsRowSource.ADMIN_OVERRIDE_ROW; overrideRow: { subject: AdminOverrideSubjectRef; findings: [ProviderSyncFindingView, ...ProviderSyncFindingView[]] } }
);

/** What needs action: the Findings menu's total, each sport league's share, and what is about no league. */
export interface FindingsNeedingAction {
  total: number;
  sportLeagues: ProviderSyncFindingLeagueCount[];
  /** The open failed jobs about no sport league (a contest's settle, a platform email), and the kinds of email with an open failure: in `total`, in no league's count. */
  withoutSportLeague: number;
}

export class FindingsService {
  constructor(private readonly deps: {
    syncFindings: Pick<ProviderSyncFindingService, 'list' | 'countNeedingAction'>;
    failedJobs: Pick<ActivityService, 'listOpenFailures' | 'countOpenFailuresByLeague'>;
    failedEmails: Pick<EmailMessageRepository, 'findKindsWithOpenFailure' | 'countKindsWithOpenFailure'>;
  }) {}

  /**
   * Every row, most serious first by the severity's declared order, then most recently seen first.
   * A row of a row's overrides lists its open findings before the closed ones, each group in the
   * list's order, and takes its severity and status from the first: a closed finding speaks for the
   * row only when none is open. It takes its latest sighting, and needs action while any finding does.
   */
  async list(): Promise<FindingsRow[]> {
    const [findings, failures, failedEmails] = await Promise.all([this.deps.syncFindings.list(), this.deps.failedJobs.listOpenFailures(), this.deps.failedEmails.findKindsWithOpenFailure()]);
    const isOpen = ({ finding }: ProviderSyncFindingView) => finding.status === ProviderSyncFindingStatus.OPEN;
    const openFirst = [...findings.filter(isOpen), ...findings.filter((view) => !isOpen(view))];
    const grouped = groupFindingsIntoRows(openFirst.map((view) => ({ view, adminOverride: view.finding.adminOverride })));
    const rows: FindingsRow[] = [
      ...grouped.map(({ overrideRow, findings: [{ view }, ...rest] }): FindingsRow => {
        const { id, severity, sportEvent, sportLeague, status } = view.finding;
        if (overrideRow === null) {
          return { source: FindingsRowSource.SYNC_FINDING, rowId: id, status, sportLeague, sportEvent, severity, needsAction: providerSyncFindingNeedsAction(view.finding), at: view.finding.lastSeenAt, finding: view };
        }
        const views: [ProviderSyncFindingView, ...ProviderSyncFindingView[]] = [view, ...rest.map((each) => each.view)];
        return {
          source: FindingsRowSource.ADMIN_OVERRIDE_ROW,
          rowId: overrideRow.subjectId,
          // Its first finding is open when any is, and the most serious of those.
          status,
          severity,
          // One row of ours is in one sport league and, where it is in an event, in one.
          sportLeague,
          sportEvent,
          needsAction: views.some(({ finding }) => providerSyncFindingNeedsAction(finding)),
          at: new Date(Math.max(...views.map(({ finding }) => finding.lastSeenAt.getTime()))),
          overrideRow: { subject: overrideRow, findings: views },
        };
      }),
      ...failures.map((failure): FindingsRow => ({
        source: FindingsRowSource.FAILED_JOB, rowId: failure.job.id, status: ProviderSyncFindingStatus.OPEN, sportLeague: failure.sportLeague, sportEvent: failure.sportEvent, severity: failedJobFindingSeverity(failure.job.status), needsAction: true, at: failure.job.completedAt ?? failure.job.createdAt, failedJob: failure,
      })),
      ...failedEmails.map((failedEmail): FindingsRow => ({
        source: FindingsRowSource.FAILED_EMAIL, rowId: failedEmail.templateKey, status: ProviderSyncFindingStatus.OPEN, sportLeague: null, sportEvent: null, severity: FAILED_EMAIL_FINDING_SEVERITY, needsAction: true, at: failedEmail.newestQueuedAt, failedEmail,
      })),
    ];
    const bySeverity = compareByEnumOrder(ProviderSyncFindingSeverityOrder);
    return rows.sort((left, right) => bySeverity(left.severity, right.severity) || right.at.getTime() - left.at.getTime());
  }

  /** What needs action now: the open sync findings of a severity that does, every open job that failed or finished with failed items, and every kind of email with an open failure. */
  async countNeedingAction(): Promise<FindingsNeedingAction> {
    const [findings, failures, failedEmailKinds] = await Promise.all([this.deps.syncFindings.countNeedingAction(), this.deps.failedJobs.countOpenFailuresByLeague(), this.deps.failedEmails.countKindsWithOpenFailure()]);
    const byLeague = new Map(findings.sportLeagues.map((league) => [league.sportLeagueId, league.count]));
    let withoutSportLeague = failedEmailKinds;
    for (const failure of failures) {
      if (failure.sportLeagueId === null) withoutSportLeague += failure.count;
      else byLeague.set(failure.sportLeagueId, (byLeague.get(failure.sportLeagueId) ?? 0) + failure.count);
    }
    const sportLeagues = [...byLeague].map(([sportLeagueId, count]) => ({ sportLeagueId, count })).sort((left, right) => left.sportLeagueId.localeCompare(right.sportLeagueId));
    return { total: findings.total + failedEmailKinds + failures.reduce((sum, failure) => sum + failure.count, 0), sportLeagues, withoutSportLeague };
  }
}
