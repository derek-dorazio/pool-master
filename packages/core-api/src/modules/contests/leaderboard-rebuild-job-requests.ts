/**
 * The job that rebuilds stored live leaderboards (#1463): its payload and the request a write
 * makes when it changed what boards are computed from. One job covers one subject, an event (every
 * board of the contests on it) or a contest (its own boards), and its dedupe key holds one such job
 * waiting per subject. A burst of writes to one event therefore queues one rebuild; a write while
 * that rebuild runs queues one more, since claiming the job released its key. Its handler is
 * `rebuildLeaderboardsJobHandler`: an event's job queues one contest job per contest on it (#2691),
 * and a contest's runs ContestService.rebuildLeaderboardSnapshots.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { ContestLeaderboardSnapshotRepository } from '@poolmaster/shared/db';
import type { JobRequests, JobStarter } from '../background-jobs/background-job-queue';
import { QueuesJobs, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';
import type { LeaderboardChanges, LeaderboardRebuilds } from './leaderboard-snapshots';

/** What a rebuild job covers. */
export const LeaderboardRebuildSubject = {
  /** Every stored board of the contests on one event. */
  EVENT: 'EVENT',
  /** The stored boards of one contest. */
  CONTEST: 'CONTEST',
} as const;
export type LeaderboardRebuildSubject = (typeof LeaderboardRebuildSubject)[keyof typeof LeaderboardRebuildSubject];

export const RebuildLeaderboardsJobPayloadSchema = z.object({
  subject: z.enum([LeaderboardRebuildSubject.EVENT, LeaderboardRebuildSubject.CONTEST]),
  id: z.string().min(1),
});
export type RebuildLeaderboardsJobPayload = z.infer<typeof RebuildLeaderboardsJobPayloadSchema>;

/** The job rebuilding one subject's boards, due at once. */
export function rebuildLeaderboardsJob(
  jobs: JobRequests,
  subject: LeaderboardRebuildSubject,
  id: string,
): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.REBUILD_LEADERBOARDS, { subject, id }, {
    dedupeKey: `${BackgroundJobType.REBUILD_LEADERBOARDS}:${subject}:${id}`,
  });
}

/**
 * The REBUILD_LEADERBOARDS job's handler (#2691). An event's job rebuilds nothing itself: it reads
 * which contests on the event have stored boards (one read) and queues one contest rebuild each,
 * so an NFL week's thousands of boards never run in one job past its lease. A contest's job
 * rebuilds that contest's boards. Run again, an event's job queues nothing still waiting (each
 * contest's dedupe key), and a contest's rebuilds the same boards from the same reads.
 */
export function rebuildLeaderboardsJobHandler(deps: {
  snapshots: Pick<ContestLeaderboardSnapshotRepository<unknown>, 'findKeysByContestsOrEvents'>;
  jobs: JobRequests;
  rebuilder: { rebuildLeaderboardSnapshots(changes: LeaderboardChanges): Promise<number> };
}) {
  return async (payload: RebuildLeaderboardsJobPayload): Promise<BackgroundJobAnswer> => {
    if (payload.subject === LeaderboardRebuildSubject.CONTEST) {
      return { changedCount: await deps.rebuilder.rebuildLeaderboardSnapshots({ sportEventIds: [], contestIds: [payload.id] }) };
    }
    const keys = await deps.snapshots.findKeysByContestsOrEvents([], [payload.id]);
    const contestIds = [...new Set(keys.map((key) => key.contestId))];
    // An event's rebuild answers one rebuild job per contest with boards on it (#2691).
    return new QueuesJobs(
      contestIds.map((contestId) => rebuildLeaderboardsJob(deps.jobs, LeaderboardRebuildSubject.CONTEST, contestId)),
      (queued) => ({ changedCount: queued }),
    );
  };
}

/** A sport event's status shows on its contests' boards, so they are rebuilt by a job written with it (#1466). */
export const rebuildEventLeaderboardsHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_STATUS_CHANGED> = {
  key: 'rebuild-event-leaderboards',
  queues: [BackgroundJobType.REBUILD_LEADERBOARDS],
  jobs: (event, { queue }) => [rebuildLeaderboardsJob(queue, LeaderboardRebuildSubject.EVENT, event.sportEvent.id)],
};

/**
 * A score, result, standing, field or game of an event is what its contests' boards are computed
 * from, so every write changing one carries the job rebuilding them (#1466): a write that fails
 * queues no rebuild.
 */
export const rebuildChangedResultsLeaderboardsHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_RESULTS_CHANGED> = {
  key: 'rebuild-leaderboards-for-changed-results',
  queues: [BackgroundJobType.REBUILD_LEADERBOARDS],
  jobs: (event, { queue }) => [rebuildLeaderboardsJob(queue, LeaderboardRebuildSubject.EVENT, event.sportEventId)],
};

/**
 * A settle's frozen standings are what its event's boards show (#1973): the event's boards are
 * rebuilt, as before the settle stopped raising the event's results (#3113). Retired with the
 * rebuild job by #3114.
 */
export const rebuildFrozenStandingsLeaderboardsHandler: DomainEventHandler<typeof DomainEventType.CONTEST_EVENT_STANDINGS_FROZEN> = {
  key: 'rebuild-leaderboards-for-frozen-standings',
  queues: [BackgroundJobType.REBUILD_LEADERBOARDS],
  jobs: (event, { queue }) => [rebuildLeaderboardsJob(queue, LeaderboardRebuildSubject.EVENT, event.sportEventId)],
};

/** A decided game changes its event's boards, as any result does. */
export const rebuildDecidedGameLeaderboardsHandler: DomainEventHandler<typeof DomainEventType.GAME_DECIDED> = {
  key: 'rebuild-leaderboards-for-decided-game',
  queues: [BackgroundJobType.REBUILD_LEADERBOARDS],
  jobs: (event, { queue }) => [rebuildLeaderboardsJob(queue, LeaderboardRebuildSubject.EVENT, event.sportEventId)],
};

/**
 * A contest's board lists the entries that submitted and each week's submitted flag (#1435), so a
 * week submitted or sent back to draft rebuilds that contest's boards (#1466). The rebuild's dedupe
 * key holds one job per contest, so a burst of members submitting queues one rebuild, never one
 * per pick (`rules/architecture-rules.md` §4). It is collected on every pick save, so it stays
 * read-free.
 */
export const rebuildContestLeaderboardsHandler: DomainEventHandler<typeof DomainEventType.CONTEST_ENTRY_SLOT_STATUS_CHANGED> = {
  key: 'rebuild-contest-leaderboards',
  queues: [BackgroundJobType.REBUILD_LEADERBOARDS],
  jobs: (event, { queue }) => [rebuildLeaderboardsJob(queue, LeaderboardRebuildSubject.CONTEST, event.contestEntrySlot.contestId)],
};

/**
 * A contest's status shows on its board, and a completed contest's board carries its final
 * standings, so every move of a contest rebuilds its boards, written with the move
 * (`ContestLifecycle`). Settlement completes a contest after its event standings are written, and
 * some contests complete with none written (a cancelled event's), so the event's rebuild written
 * with the standings can run before the move; this one cannot.
 */
export const rebuildMovedContestLeaderboardsHandler: DomainEventHandler<typeof DomainEventType.CONTEST_STATUS_CHANGED> = {
  key: 'rebuild-moved-contest-leaderboards',
  queues: [BackgroundJobType.REBUILD_LEADERBOARDS],
  jobs: (event, { queue }) => [rebuildLeaderboardsJob(queue, LeaderboardRebuildSubject.CONTEST, event.contest.id)],
};

/**
 * A Clutch Card's board is its players' stored Game scores (#2030), which the scoring job writes
 * after the box score that changed them, so their write carries the rebuild of each event a
 * running contest scores (#2681). Scores only the league's own profile reads (for ratings) rebuild
 * none.
 */
export const rebuildScoredGamesLeaderboardsHandler: DomainEventHandler<typeof DomainEventType.GAME_PLAYER_SCORES_WRITTEN> = {
  key: 'rebuild-leaderboards-for-scored-games',
  queues: [BackgroundJobType.REBUILD_LEADERBOARDS],
  when: (event) => event.contestScoredSportEventIds.length > 0,
  jobs: (event, { queue }) => event.contestScoredSportEventIds.map((sportEventId) => rebuildLeaderboardsJob(queue, LeaderboardRebuildSubject.EVENT, sportEventId)),
};

/** Queues a rebuild job per event or contest a write changed, each one waiting at most once. */
export class JobLeaderboardRebuilds implements LeaderboardRebuilds {
  constructor(private readonly jobs: JobRequests & Pick<JobStarter, 'enqueueAll'>) {}

  contestsChanged(contestIds: readonly string[]): Promise<void> {
    return this.queue(LeaderboardRebuildSubject.CONTEST, contestIds);
  }

  private async queue(subject: LeaderboardRebuildSubject, ids: readonly string[]): Promise<void> {
    await this.jobs.enqueueAll([...new Set(ids)].map((id) => rebuildLeaderboardsJob(this.jobs, subject, id)));
  }
}

/**
 * A contest settled again by a Re-settle (18.B) shows its corrected standings: its boards rebuild,
 * written with its re-settle marked done.
 */
export const rebuildCorrectedContestLeaderboardsHandler: DomainEventHandler<typeof DomainEventType.CONTEST_RESULTS_CORRECTED> = {
  key: 'rebuild-corrected-contest-leaderboards',
  queues: [BackgroundJobType.REBUILD_LEADERBOARDS],
  jobs: (event, { queue }) => [rebuildLeaderboardsJob(queue, LeaderboardRebuildSubject.CONTEST, event.contestId)],
};
