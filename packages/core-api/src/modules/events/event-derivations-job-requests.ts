/**
 * The job that brings one event's worked-out facts up to date (#4550): its slots' dates, its slots'
 * and Games' locks, its tiebreaker games, then the statuses that follow. Every other writer of an
 * event's games works these out in its own unit of work; two causes wait for this job instead:
 * - a bracket write, whose dates, locks and tiebreaker games are one value per round, each a write
 *   of its own, so the request or sync that made it does not hold them (#2833). Its new Games carry
 *   their lock from the insert (`gameLockOf`, #3376);
 * - a sport league's new lock profile (#3080), which can move the locks of many events.
 *
 * Its handler (`event-derivations-job.ts`) composes nothing of its own: it asks the facts' one
 * owner, `EventDerivations.afterWrite`, what a writer of the event's games asks. One job waits per
 * event, whichever cause asked, and it works the facts out from the event as it stands when it runs.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const RefreshEventDerivationsJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
});
export type RefreshEventDerivationsJobPayload = z.infer<typeof RefreshEventDerivationsJobPayloadSchema>;

function refreshEventDerivationsJob(jobs: JobRequests, sportEventId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.REFRESH_EVENT_DERIVATIONS, { sportEventId }, { dedupeKey: `${BackgroundJobType.REFRESH_EVENT_DERIVATIONS}:${sportEventId}` });
}

/** A bracket write's loaded, timed or paired games can move every fact the event's games decide. */
export const refreshBracketWrittenDerivationsHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_BRACKET_WRITTEN> = {
  key: 'refresh-bracket-written-derivations',
  queues: [BackgroundJobType.REFRESH_EVENT_DERIVATIONS],
  jobs: (event, { queue }) => [refreshEventDerivationsJob(queue, event.sportEventId)],
};

/**
 * A sport league's new lock profile (#3080): each event the change can move a lock of is worked
 * out again, one job per event, all collected into the writer's one insert. A job already waiting
 * for an event is joined, so a second delivery queues nothing new.
 */
export const refreshLockProfileDerivationsHandler: DomainEventHandler<typeof DomainEventType.SPORT_LEAGUE_LOCK_PROFILE_CHANGED> = {
  key: 'refresh-lock-profile-derivations',
  queues: [BackgroundJobType.REFRESH_EVENT_DERIVATIONS],
  jobs: (event, { queue }) => event.sportEventIds.map((sportEventId) => refreshEventDerivationsJob(queue, sportEventId)),
};
