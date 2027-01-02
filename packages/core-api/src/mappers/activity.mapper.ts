/**
 * Activity mapper (#1819): one background job, with the sync runs it ran and the names of the
 * sport league and event it is about, as the grid shows it.
 */
import type { ActivityJobDetailDto, ActivityJobDto, ActivityJobItemDto } from '@poolmaster/shared/dto';
import { type BackgroundJob, formatPersonName, JobItemStatus } from '@poolmaster/shared/domain';
import type { ActivityJob, ActivityJobDetail, ActivityJobItem } from '../modules/activity/activity-service';

export function toActivityJobDto(row: ActivityJob): ActivityJobDto {
  return { ...jobFields(row), canRetry: row.canRetry };
}

/** What a job's row and its opened detail both answer: all but whether it can be retried, which the detail says by its consequence. */
function jobFields({ job, kind, syncRunIds, sportLeague, sportEvent, waitingUntil, canClose }: ActivityJob): Omit<ActivityJobDto, 'canRetry'> {
  return {
    id: job.id,
    type: job.type,
    kind,
    status: job.status,
    sportLeagueId: job.sportLeagueId ?? null,
    sportEventId: job.sportEventId ?? null,
    sportLeague: sportLeague === null ? null : { id: sportLeague.id, name: sportLeague.name },
    sportEvent: sportEvent === null ? null : { id: sportEvent.id, name: sportEvent.name, weekName: sportEvent.weekName },
    attempts: job.attempts,
    runAt: job.runAt.toISOString(),
    waitingUntil: waitingUntil?.toISOString() ?? null,
    createdAt: job.createdAt.toISOString(),
    completedAt: job.completedAt?.toISOString() ?? null,
    lastError: job.lastError ?? null,
    trigger: job.trigger,
    startedBy: job.startedBy ? { id: job.startedBy.id, displayName: formatPersonName(job.startedBy) } : null,
    startedAt: job.startedAt?.toISOString() ?? null,
    durationSeconds: durationSeconds(job),
    changedCount: job.changedCount ?? null,
    errorType: job.errorType ?? null,
    itemCount: job.itemCount ?? null,
    itemErrorCount: job.itemErrorCount,
    result: job.result ?? null,
    syncRunIds: [...syncRunIds],
    canClose,
    closedAt: job.closedAt?.toISOString() ?? null,
  };
}

/** One job as a root admin opens it (#4495): its row, how its items stand, and what a retry would do. */
export function toActivityJobDetailDto({ row, items, retryConsequence }: ActivityJobDetail): ActivityJobDetailDto {
  return {
    ...jobFields(row),
    items: items === null ? null : {
      queued: items[JobItemStatus.QUEUED],
      running: items[JobItemStatus.RUNNING],
      done: items[JobItemStatus.SUCCEEDED],
      failed: items[JobItemStatus.FAILED],
    },
    retryConsequence,
  };
}

/** One item of a job (#4495). */
export function toActivityJobItemDto({ item, canRetry }: ActivityJobItem): ActivityJobItemDto {
  return {
    id: item.id,
    subjectKind: item.subject.kind ?? null,
    subjectId: item.subject.id ?? null,
    code: item.subject.code ?? null,
    name: item.name,
    status: item.status,
    attempts: item.attempts,
    runAt: item.runAt.toISOString(),
    startedAt: item.startedAt?.toISOString() ?? null,
    completedAt: item.completedAt?.toISOString() ?? null,
    changedCount: item.changedCount ?? null,
    errorType: item.errorType ?? null,
    lastError: item.lastError ?? null,
    canRetry,
  };
}

/** Its latest try's length in whole seconds, once it has finished; null before. */
function durationSeconds(job: BackgroundJob): number | null {
  if (job.startedAt === undefined || job.completedAt === undefined) return null;
  return Math.max(0, Math.round((job.completedAt.getTime() - job.startedAt.getTime()) / 1000));
}
