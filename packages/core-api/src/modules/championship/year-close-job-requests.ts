/**
 * The jobs that close a league's championship year (#2021, plan §9c): their payloads, the
 * requests, and the handlers that collect them. A year closes once every contest in it is final
 * and every Season of it, in the sport leagues the league ran contests in, has completed every phase
 * it plays (#2158); so a contest going final and a Season phase completing are the two writes that
 * can close one. Each job reads the year as it stands when it runs and closes it at most once. The
 * dedupe key holds one job waiting per contest and per Season.
 */

import { z } from 'zod';
import { BackgroundJobType, ContestStatus, SeasonCompetitionStatus } from '@poolmaster/shared/domain';
import type { DomainEventType } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';

export const CloseLeagueChampionshipYearJobPayloadSchema = z.object({
  contestId: z.string().min(1),
});

export const CloseSeasonChampionshipYearsJobPayloadSchema = z.object({
  sportLeagueId: z.string().min(1),
  sportLeagueSeasonId: z.string().min(1),
});

/** A contest gone final can close its league's year. */
export const closeLeagueChampionshipYearHandler: DomainEventHandler<typeof DomainEventType.CONTEST_STATUS_CHANGED> = {
  key: 'close-league-championship-year',
  queues: [BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR],
  when: (event) => event.to === ContestStatus.COMPLETED,
  jobs: (event, { queue }) => [queue.request(BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR, { contestId: event.contest.id }, {
    dedupeKey: `${BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR}:${event.contest.id}`,
  })],
};

/**
 * A Season phase completed can close the year of each league with a contest in its Season. A phase
 * starting never can: it is unfinished itself, so the year closes only once it ends, which is its
 * own event. A job, since it reaches every such league.
 */
export const closeSeasonChampionshipYearsHandler: DomainEventHandler<typeof DomainEventType.SEASON_PHASE_STATUS_CHANGED> = {
  key: 'close-season-championship-years',
  queues: [BackgroundJobType.CLOSE_SEASON_CHAMPIONSHIP_YEARS],
  when: (event) => event.to === SeasonCompetitionStatus.COMPLETED,
  jobs: (event, { queue }) => [queue.request(
    BackgroundJobType.CLOSE_SEASON_CHAMPIONSHIP_YEARS,
    { sportLeagueId: event.sportLeagueId, sportLeagueSeasonId: event.sportLeagueSeasonId },
    { dedupeKey: `${BackgroundJobType.CLOSE_SEASON_CHAMPIONSHIP_YEARS}:${event.sportLeagueSeasonId}` },
  )],
};
