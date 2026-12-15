/**
 * The job that moves a Season competition a Season slot cancelled as unplayed reaches (#2158, 14c,
 * 26.4c), with its phase (`SeasonCompetitionStatusService`), its payloads and its request. Every
 * other slot move derives its competition in the writer's own unit of work (`EventDerivations`,
 * #3111); #3117 has the unplayed-week cancel do so too, and the job goes. The dedupe key holds one
 * job waiting per target.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

/**
 * The one Season competition to refresh. The competitions whose FINAL an event plays follow its
 * derivation now (#3111), so no job names an event any more.
 */
export const RefreshSeasonCompetitionStatusJobPayloadSchema = z.object({
  sportLeagueId: z.string().min(1),
  seasonCompetitionId: z.string().min(1),
});
export type RefreshSeasonCompetitionStatusJobPayload = z.infer<typeof RefreshSeasonCompetitionStatusJobPayloadSchema>;

export const RefreshSeasonPhaseStatusJobPayloadSchema = z.object({
  sportLeagueId: z.string().min(1),
  seasonPhaseId: z.string().min(1),
});

/** One refresh waiting per competition. */
function competitionRefresh(jobs: JobRequests, payload: RefreshSeasonCompetitionStatusJobPayload): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS, payload, {
    dedupeKey: `${BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS}:${payload.seasonCompetitionId}`,
  });
}

/** A Season slot cancelled as unplayed (26.4c) can move its competition, as any slot move can: the competition is refreshed. */
export const refreshUnplayedSlotCompetitionHandler: DomainEventHandler<typeof DomainEventType.SEASON_SLOT_FOUND_UNPLAYED> = {
  key: 'refresh-unplayed-slot-competition',
  queues: [BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS],
  jobs: (event, { queue }) => [competitionRefresh(queue, {
    sportLeagueId: event.sportLeagueId,
    seasonCompetitionId: event.seasonCompetitionId,
  })],
};



