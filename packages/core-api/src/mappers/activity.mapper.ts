/**
 * Activity mapper (#1819): one background job, with the sync runs it ran and the names of the
 * sport league and event it is about, as the grid shows it.
 */
import type { ActivityJobDto } from '@poolmaster/shared/dto';
import { type BackgroundJob, formatPersonName } from '@poolmaster/shared/domain';
import type { ActivityJob } from '../modules/activity/activity-service';

export function toActivityJobDto({ job, kind, syncRunIds, sportLeague, sportEvent, waitingUntil, canRetry, canClose }: ActivityJob): ActivityJobDto {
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
    result: job.result ?? null,
    syncRunIds: [...syncRunIds],
    canRetry,
    canClose,
    closedAt: job.closedAt?.toISOString() ?? null,
  };
}

/** Its latest try's length in whole seconds, once it has finished; null before. */
function durationSeconds(job: BackgroundJob): number | null {
  if (job.startedAt === undefined || job.completedAt === undefined) return null;
  return Math.max(0, Math.round((job.completedAt.getTime() - job.startedAt.getTime()) / 1000));
}
