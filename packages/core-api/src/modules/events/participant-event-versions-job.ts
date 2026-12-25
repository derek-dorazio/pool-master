/**
 * The RAISE_PARTICIPANT_EVENT_VERSIONS job (#3910): a participant's name, or another of their own
 * facts a board shows, was written with a new value, so every event whose field holds them gets a
 * new schedule version (`SportEvent.scheduleVersion`). The leaderboard cache keys each board on its
 * events' schedule versions (#3114), so the next read of any board showing the participant is
 * computed again and shows the new name.
 *
 * Not in the participant writer's unit of work: the lock order is sport event before participant,
 * and a golfer is in forty fields, so a participant write that went on to write those events could
 * deadlock against a field sync holding one of them. The writer queues this job with its write; the
 * job, in a unit of its own, takes the events' row locks in id order and raises their versions
 * through their one owner (`markScheduleChanged`). Run twice, it raises them twice, which only
 * computes the boards once more. The delay is the job's: seconds.
 */

import { z } from 'zod';
import { AdminOverrideLockScope, BackgroundJobType, type BackgroundJobOutcome, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { ScopeLocks, SportEventRepository } from '@poolmaster/shared/db';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType, ParticipantNamesChanged } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const RaiseParticipantEventVersionsJobPayloadSchema = z.object({
  /** The participants whose shown facts moved: our ids only. */
  participantIds: z.array(z.string().min(1)).min(1),
});
export type RaiseParticipantEventVersionsJobPayload = z.infer<typeof RaiseParticipantEventVersionsJobPayloadSchema>;

/**
 * One job for one write's participants: a write says the event once, with every participant it
 * changed. No dedupe key: each write's participants differ, and a second run only computes the
 * boards once more.
 */
function raiseParticipantEventVersionsJob(jobs: JobRequests, changed: Omit<ParticipantNamesChanged, 'type'>): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.RAISE_PARTICIPANT_EVENT_VERSIONS, { participantIds: [...new Set(changed.participantIds)].sort() }, { dedupeKey: null });
}

/** A participant's shown facts moving moves every board that shows them (#3910). */
export const raiseParticipantEventVersionsHandler: DomainEventHandler<typeof DomainEventType.PARTICIPANT_NAMES_CHANGED> = {
  key: 'raise-participant-event-versions',
  queues: [BackgroundJobType.RAISE_PARTICIPANT_EVENT_VERSIONS],
  jobs: (event, { queue }) => [raiseParticipantEventVersionsJob(queue, event)],
};

export interface ParticipantEventVersionsDeps {
  sportEvents: Pick<SportEventRepository, 'findIdsFielding' | 'markScheduleChanged'>;
  /** The events' row locks, taken in id order before their versions move (sport event before participant). */
  locks: Pick<ScopeLocks, 'lockEach'>;
}

/**
 * The job's handler, in the job's unit of work: the events whose field holds the participants, each
 * locked, each raised once. Answers how many events it raised.
 */
export function raiseParticipantEventVersionsJobHandler(deps: ParticipantEventVersionsDeps): (payload: RaiseParticipantEventVersionsJobPayload) => Promise<BackgroundJobOutcome> {
  return async ({ participantIds }) => {
    const sportEventIds = await deps.sportEvents.findIdsFielding(participantIds);
    await deps.locks.lockEach(AdminOverrideLockScope.SPORT_EVENT, sportEventIds);
    await deps.sportEvents.markScheduleChanged(sportEventIds);
    return { changedCount: sportEventIds.length };
  };
}
