/**
 * The SYNC_LEAGUE_EVENTS job's payload (#1819): one sport league's events sync. The schedule
 * queues one per synced league, which reads the league's current Season and every later one
 * (#2003); an admin's Sync now queues one for the league they are on, for one Season or those.
 * What started it is the job's own (#1861), not the payload's.
 */

import { z } from 'zod';
import { BackgroundJobType, ProviderSyncStart } from '@poolmaster/shared/domain';
import type { BackgroundJobOptions, JobRequests } from '../background-jobs/background-job-queue';
import type { BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';
import type { DomainEventType } from '../domain-events/domain-event';

/** Which Seasons one events sync reads (#3014): the choice changes which findings its run resolves. */
export const SyncLeagueEventsOf = {
  /** One named Season (a new Season's slate, or an admin's Sync now of last season, say): it resolves no league-wide finding, since another Season may still hold the place. */
  SEASON: 'SEASON',
  /** The league's current Season and every later one, as the job runs: the schedule's sync, and an admin's Sync now naming no Season. */
  ALL_SEASONS: 'ALL_SEASONS',
} as const;
export type SyncLeagueEventsOf = (typeof SyncLeagueEventsOf)[keyof typeof SyncLeagueEventsOf];

export const SyncLeagueEventsJobPayloadSchema = z.discriminatedUnion('of', [
  z.object({ of: z.literal(SyncLeagueEventsOf.SEASON), sportLeagueId: z.uuid(), sportLeagueSeasonId: z.uuid() }),
  z.object({ of: z.literal(SyncLeagueEventsOf.ALL_SEASONS), sportLeagueId: z.uuid() }),
]);
export type SyncLeagueEventsJobPayload = z.infer<typeof SyncLeagueEventsJobPayloadSchema>;

/**
 * The job syncing one league's events. Its dedupe key holds one such job waiting per league and
 * Season asked for, so a schedule pass and an admin's press close together sync once, while an
 * admin asking for one Season (last season, say) gets a job of their own.
 */
export function syncLeagueEventsJob(
  jobs: JobRequests,
  payload: SyncLeagueEventsJobPayload,
  options: Omit<BackgroundJobOptions, 'dedupeKey'>,
): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.SYNC_LEAGUE_EVENTS, payload, {
    ...options,
    dedupeKey: payload.of === SyncLeagueEventsOf.SEASON
      ? `${BackgroundJobType.SYNC_LEAGUE_EVENTS}:${payload.sportLeagueId}:${payload.of}:${payload.sportLeagueSeasonId}`
      : `${BackgroundJobType.SYNC_LEAGUE_EVENTS}:${payload.sportLeagueId}:${payload.of}`,
  });
}

/**
 * A root admin's new Season (#1995) has its slate read at once: one events sync of that Season,
 * named so the run does not depend on which Season is current. Only for a provider the clock
 * starts: a provider whose syncs start on load has no document to read yet, and its first
 * EVENTS load syncs the Season (#3393).
 */
export const syncCreatedSeasonHandler: DomainEventHandler<typeof DomainEventType.SPORT_LEAGUE_SEASON_CREATED> = {
  key: 'sync-created-season',
  queues: [BackgroundJobType.SYNC_LEAGUE_EVENTS],
  when: (event) => event.syncStart === ProviderSyncStart.SCHEDULED,
  jobs: (event, { queue }) => [syncLeagueEventsJob(queue, { of: SyncLeagueEventsOf.SEASON, sportLeagueId: event.sportLeagueId, sportLeagueSeasonId: event.sportLeagueSeasonId }, {})],
};
