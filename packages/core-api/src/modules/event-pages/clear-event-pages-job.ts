/**
 * The CLEAR_EVENT_PAGES job (#3884): the public event pages' kept copies at the CDN are cleared once
 * a change they show has committed. Its payload, its request, the domain event handlers that queue
 * it, and its handler.
 *
 * Which changes an event page shows is said once, here: `EventPagesRead` is the list of domain
 * events the pages read, and each is mapped to this job in the one handler map. A writer raises its
 * change on a real change and knows nothing of pages; the handler compares nothing again.
 *
 * The job is written with the change's unit of work, so a change that commits always has its clear,
 * and its one dedupe key holds one job waiting at most, so a sync that changes 300 events queues
 * one. It runs as a fetch with no unit of work open (the call leaves the process) and awaits the
 * CDN's answer: a refused or lost clear throws, and the runner tries it again. A clear run twice
 * clears the pages twice and changes nothing else.
 *
 * It clears in two rounds (audit E1). Each API task keeps its own copy of a page's reads for
 * `PUBLIC_READ_CACHE_TTL_MS`, so a visitor's refill after the first round can be served from a copy
 * made before the change, and the CDN would keep that for the hour. So the first round's run answers
 * the settled round as its own next run, queued `CDN_INVALIDATION_SETTLE_MS` later with the first
 * round's outcome: no job worker waits out the settle. The settled round has no dedupe key, so a
 * later first round always gets a settled round of its own after it, and a settled round queues
 * nothing more.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { CDN_INVALIDATION_SETTLE_MS, type CdnInvalidator } from '../../core/cdn-invalidator';
import type { Clock } from '../../core/clock';
import { PublicReadPath } from '../../core/public-cache';
import { QueuesJobs } from '../background-jobs/background-job-outcome';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { FetchThenWrite } from '../background-jobs/background-job-runner';
import { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

/** Which round of the clear a run is: a change queues the first; the settled one is its next run (audit E1). */
export const ClearEventPagesJobPayloadSchema = z.object({ round: z.enum(['FIRST', 'SETTLED']) });
type ClearEventPagesJobPayload = z.infer<typeof ClearEventPagesJobPayloadSchema>;

/** The one clear: every page, so its key holds one waiting however many changes asked for it. */
function clearEventPagesJob(jobs: JobRequests): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.CLEAR_EVENT_PAGES, { round: 'FIRST' }, { dedupeKey: BackgroundJobType.CLEAR_EVENT_PAGES });
}

/**
 * The changes an event page shows (`EventPageService`): its offer's event and slot (an event made,
 * its name, a slot's dates, whether it started), whether the offer opens now (the event's status, a
 * slot's status) and when it closes (its lock), and what an offer's checks read: a field sync that
 * changed a row (not every field sync), the event's games (loaded, timed, paired, moved, postponed,
 * cancelled or put back: what a pick'em or survivor offer counts and a squares offer chooses from), a
 * spread an against-the-spread offer needs, which is a games write, the seats a bracket offer checks
 * (#3896), and a later side a result filled, which a later slot's field and the bracket checks read.
 * A plain final that sends nobody on changes none of these, so a decided game alone clears nothing
 * (#3913);
 * a draft deleted, whose slot an offer may name (#3895); and a start slot's player set built, which
 * a tiered or budget offer opens on (#3921).
 */
type EventPagesRead =
  | typeof DomainEventType.SPORT_EVENTS_CREATED
  | typeof DomainEventType.SPORT_EVENT_DETAILS_CHANGED
  | typeof DomainEventType.SPORT_EVENT_RESCHEDULED
  | typeof DomainEventType.SEASON_SLOT_DATES_MOVED
  | typeof DomainEventType.SPORT_EVENT_STATUS_CHANGED
  | typeof DomainEventType.SEASON_SLOT_STATUS_CHANGED
  | typeof DomainEventType.CONTEST_LOCKS_MOVED
  | typeof DomainEventType.SPORT_EVENT_FIELD_CHANGED
  | typeof DomainEventType.SPORT_EVENT_GAMES_CHANGED
  | typeof DomainEventType.GAMES_POSTPONED_OR_MOVED
  | typeof DomainEventType.MATCH_SIDES_CHANGED
  | typeof DomainEventType.GAME_CANCELLATIONS_CHANGED
  | typeof DomainEventType.SEASON_SLOT_SEATS_CHANGED
  | typeof DomainEventType.SPORT_EVENT_DELETED
  | typeof DomainEventType.PLAYER_TIER_SET_BUILT;

function clearEventPagesOn<T extends EventPagesRead>(key: string): DomainEventHandler<T> {
  return { key, queues: [BackgroundJobType.CLEAR_EVENT_PAGES], jobs: (_event, { queue }) => [clearEventPagesJob(queue)] };
}

/** The handler of each change the pages read, by its event type: what the handler map takes. */
export const CLEAR_EVENT_PAGES_ON = {
  [DomainEventType.SPORT_EVENTS_CREATED]: clearEventPagesOn('clear-event-pages-on-events-created'),
  [DomainEventType.SPORT_EVENT_DETAILS_CHANGED]: clearEventPagesOn('clear-event-pages-on-details-changed'),
  [DomainEventType.SPORT_EVENT_RESCHEDULED]: clearEventPagesOn('clear-event-pages-on-rescheduled'),
  [DomainEventType.SEASON_SLOT_DATES_MOVED]: clearEventPagesOn('clear-event-pages-on-slot-dates-moved'),
  [DomainEventType.SPORT_EVENT_STATUS_CHANGED]: clearEventPagesOn('clear-event-pages-on-event-status'),
  [DomainEventType.SEASON_SLOT_STATUS_CHANGED]: clearEventPagesOn('clear-event-pages-on-slot-status'),
  [DomainEventType.CONTEST_LOCKS_MOVED]: clearEventPagesOn('clear-event-pages-on-locks-moved'),
  [DomainEventType.SPORT_EVENT_FIELD_CHANGED]: clearEventPagesOn('clear-event-pages-on-field-changed'),
  [DomainEventType.SPORT_EVENT_GAMES_CHANGED]: clearEventPagesOn('clear-event-pages-on-games-changed'),
  [DomainEventType.GAMES_POSTPONED_OR_MOVED]: clearEventPagesOn('clear-event-pages-on-games-postponed'),
  [DomainEventType.MATCH_SIDES_CHANGED]: clearEventPagesOn('clear-event-pages-on-sides-changed'),
  [DomainEventType.GAME_CANCELLATIONS_CHANGED]: clearEventPagesOn('clear-event-pages-on-cancellations-changed'),
  [DomainEventType.SEASON_SLOT_SEATS_CHANGED]: clearEventPagesOn('clear-event-pages-on-seats-changed'),
  [DomainEventType.SPORT_EVENT_DELETED]: clearEventPagesOn('clear-event-pages-on-event-deleted'),
  [DomainEventType.PLAYER_TIER_SET_BUILT]: clearEventPagesOn('clear-event-pages-on-player-set-built'),
} as const satisfies { [T in EventPagesRead]: DomainEventHandler<T> };

/**
 * The job's handler: one awaited clear of the pages, then nothing to write but, after the first
 * round, the settled round queued for once every task's own copy has run out.
 */
export function clearEventPagesJobHandler(
  cdn: Pick<CdnInvalidator, 'invalidateNow'>,
  jobs: JobRequests,
  now: Clock,
): FetchThenWrite<ClearEventPagesJobPayload> {
  return {
    fetch: async ({ round }) => {
      await cdn.invalidateNow([PublicReadPath.EVENT_PAGES]);
      if (round === 'SETTLED') return () => Promise.resolve({ changedCount: 1 });
      const settled = jobs.request(BackgroundJobType.CLEAR_EVENT_PAGES, { round: 'SETTLED' }, {
        runAt: new Date(now().getTime() + CDN_INVALIDATION_SETTLE_MS),
        dedupeKey: null,
      });
      return () => Promise.resolve(new QueuesJobs([settled], () => ({ changedCount: 1 })));
    },
  };
}
