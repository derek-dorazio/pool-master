import { BackgroundJobSubjectKind, BackgroundJobType, type BackgroundJobRequest, type JobStart } from '@poolmaster/shared/domain';
import type { LeaderboardRebuilds } from '../../packages/core-api/src/modules/contests/leaderboard-snapshots';

/** The rebuild job a write of an event's results carries: what the real handler names, for one event. */
export function eventRebuildJob(sportEventId: string, start: JobStart): BackgroundJobRequest {
  return { ...rebuildJob('EVENT', sportEventId, start), sportEventId };
}

/** A contest's rebuild job, as a week submitted or sent back to draft writes it (#1466). */
export function contestRebuildJob(contestId: string, start: JobStart): BackgroundJobRequest {
  return rebuildJob('CONTEST', contestId, start);
}

function rebuildJob(subject: 'EVENT' | 'CONTEST', id: string, start: JobStart): BackgroundJobRequest {
  return {
    type: BackgroundJobType.REBUILD_LEADERBOARDS,
    payload: { subject, id },
    dedupeKey: `${BackgroundJobType.REBUILD_LEADERBOARDS}:${subject}:${id}`,
    start,
    subject: { kind: subject === 'EVENT' ? BackgroundJobSubjectKind.SPORT_EVENT : BackgroundJobSubjectKind.CONTEST, id },
  };
}

/**
 * Records what each write told the leaderboard rebuilds (#1435), in place of rebuilding anything.
 * Writes now carry their rebuild jobs through the domain event map (#1946), so this records only
 * the direct calls.
 */
export class RecordingLeaderboardRebuilds implements LeaderboardRebuilds {
  readonly contestIds: string[] = [];

  async contestsChanged(contestIds: readonly string[]): Promise<void> {
    this.contestIds.push(...contestIds);
  }
}

/** The live standings job a write of an event's results, or a decided game, carries (#2849), for one event. */
export function eventLiveStandingsJob(sportEventId: string, start: JobStart): BackgroundJobRequest {
  return {
    type: BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS,
    payload: { sportEventId },
    sportEventId,
    dedupeKey: `${BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS}:${sportEventId}`,
    start,
  };
}
