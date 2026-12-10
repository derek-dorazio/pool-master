/**
 * The live standings jobs' handlers (#2849), apart from their payloads so the job registry's
 * schemas need not import the service. A job that throws is tried again by the runner: no sweep
 * looks again, and a moment stays due for its hour.
 */

import type { BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { ContestLiveStandingsJobPayload, SportEventLiveStandingsJobPayload } from './live-standings-job-requests';
import type { LiveStandings } from './live-standings';

/** SPORT_EVENT_LIVE_STANDINGS: queues each live contest's check on the event. */
export function sportEventLiveStandingsJobHandler(standings: Pick<LiveStandings, 'queueEventContests'>, now: () => Date) {
  return ({ sportEventId }: SportEventLiveStandingsJobPayload): Promise<BackgroundJobAnswer> => standings.queueEventContests(sportEventId, now());
}

/** CONTEST_LIVE_STANDINGS: tells one live contest the standings emails due when the job runs. */
export function contestLiveStandingsJobHandler(standings: Pick<LiveStandings, 'tellContest'>, now: () => Date) {
  return ({ contestId }: ContestLiveStandingsJobPayload): Promise<BackgroundJobAnswer> => standings.tellContest(contestId, now());
}
