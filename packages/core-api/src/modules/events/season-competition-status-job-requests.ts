/**
 * The jobs that carry status up from Season slots to Season competitions and phases (#2158, 14c):
 * their payloads, the requests, and the handlers that collect them. Each recomputes its target as it
 * stands when the job runs and writes only what moved (`SeasonCompetitionStatusService`). The dedupe
 * key holds one job waiting per target; a job already claimed has cleared its key, so a change that
 * lands while one runs queues another and nothing is lost.
 */

import { z } from 'zod';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

/** What one Season competition status refresh covers. */
export const SeasonCompetitionRefreshOf = {
  /** One Season competition, after one of its slots moved. */
  COMPETITION: 'COMPETITION',
  /** The competitions whose FINAL slot an event plays, after a result was written in it: a corrected final moves the champion. */
  EVENT_FINALS: 'EVENT_FINALS',
  /** Every competition of one Season, one after another: the migration that first fills them (one job per Season). */
  SEASON: 'SEASON',
} as const;
export type SeasonCompetitionRefreshOf = (typeof SeasonCompetitionRefreshOf)[keyof typeof SeasonCompetitionRefreshOf];

export const RefreshSeasonCompetitionStatusJobPayloadSchema = z.discriminatedUnion('of', [
  z.object({ of: z.literal(SeasonCompetitionRefreshOf.COMPETITION), sportLeagueId: z.string().min(1), seasonCompetitionId: z.string().min(1) }),
  z.object({ of: z.literal(SeasonCompetitionRefreshOf.EVENT_FINALS), sportEventId: z.string().min(1) }),
  z.object({ of: z.literal(SeasonCompetitionRefreshOf.SEASON), sportLeagueId: z.string().min(1), sportLeagueSeasonId: z.string().min(1) }),
]);
export type RefreshSeasonCompetitionStatusJobPayload = z.infer<typeof RefreshSeasonCompetitionStatusJobPayloadSchema>;

export const RefreshSeasonPhaseStatusJobPayloadSchema = z.object({
  sportLeagueId: z.string().min(1),
  seasonPhaseId: z.string().min(1),
});

/**
 * One refresh waiting per target: `target` is the id the payload names (a competition, or an
 * event). Only the first-fill migration queues a whole Season's, in SQL.
 */
function competitionRefresh(jobs: Pick<BackgroundJobQueue, 'request'>, payload: RefreshSeasonCompetitionStatusJobPayload, target: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS, payload, {
    dedupeKey: `${BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS}:${payload.of}:${target}`,
  });
}

/** A Season slot that moved can move its competition: the competition is refreshed. */
export const refreshSeasonCompetitionStatusHandler: DomainEventHandler<typeof DomainEventType.SEASON_SLOT_STATUS_CHANGED> = {
  key: 'refresh-season-competition-status',
  queues: [BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS],
  // A test slot is never one the rule reads, so its move changes no competition.
  when: (event) => !event.isTestSlot,
  jobs: (event, { queue }) => [competitionRefresh(queue, {
    of: SeasonCompetitionRefreshOf.COMPETITION,
    sportLeagueId: event.sportLeagueId,
    seasonCompetitionId: event.seasonCompetitionId,
  }, event.seasonCompetitionId)],
};

/** A Season slot cancelled as unplayed (26.4c) can move its competition, as any slot move can: the competition is refreshed. */
export const refreshUnplayedSlotCompetitionHandler: DomainEventHandler<typeof DomainEventType.SEASON_SLOT_FOUND_UNPLAYED> = {
  key: 'refresh-unplayed-slot-competition',
  queues: [BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS],
  jobs: (event, { queue }) => [competitionRefresh(queue, {
    of: SeasonCompetitionRefreshOf.COMPETITION,
    sportLeagueId: event.sportLeagueId,
    seasonCompetitionId: event.seasonCompetitionId,
  }, event.seasonCompetitionId)],
};

/**
 * A result written in an event can be its FINAL's, corrected after the competition completed: the
 * competitions whose FINAL slot the event plays are refreshed, so the champion follows the feed
 * whether or not a contest covers it. The job reads which slots are FINALs; an event with none
 * writes nothing.
 */
export const refreshFinalChampionHandler: DomainEventHandler<typeof DomainEventType.MATCH_STATUS_CHANGED> = {
  key: 'refresh-final-champion',
  queues: [BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS],
  jobs: (event, { queue }) => [competitionRefresh(queue, { of: SeasonCompetitionRefreshOf.EVENT_FINALS, sportEventId: event.sportEventId }, event.sportEventId)],
};

/** A Season competition that moved can move its phase: the phase is refreshed. */
export const refreshSeasonPhaseStatusHandler: DomainEventHandler<typeof DomainEventType.SEASON_COMPETITION_STATUS_CHANGED> = {
  key: 'refresh-season-phase-status',
  queues: [BackgroundJobType.REFRESH_SEASON_PHASE_STATUS],
  jobs: (event, { queue }) => [queue.request(
    BackgroundJobType.REFRESH_SEASON_PHASE_STATUS,
    { sportLeagueId: event.sportLeagueId, seasonPhaseId: event.seasonPhaseId },
    { dedupeKey: `${BackgroundJobType.REFRESH_SEASON_PHASE_STATUS}:${event.seasonPhaseId}` },
  )],
};

