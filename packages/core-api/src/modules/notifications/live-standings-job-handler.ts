/**
 * The live standings jobs' handlers (#2849), apart from their payloads so the job registry's
 * schemas need not import the service. A job that throws is tried again by the runner: no sweep
 * looks again, and a moment stays due for its hour.
 */

import type { BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { ContestLiveStandingsJobPayload, ContestStandingsAbout, SportEventLiveStandingsJobPayload } from './live-standings-job-requests';
import type { LiveStandings } from './live-standings';

/** SPORT_EVENT_LIVE_STANDINGS: queues each live contest's check on the event. */
export function sportEventLiveStandingsJobHandler(standings: Pick<LiveStandings, 'queueEventContests'>, now: () => Date) {
  return ({ sportEventId }: SportEventLiveStandingsJobPayload): Promise<BackgroundJobAnswer> => standings.queueEventContests(sportEventId, now());
}

/** CONTEST_LIVE_STANDINGS: queues one live contest's standings emails due and untold when the job runs, a job each. */
export function contestLiveStandingsJobHandler(standings: Pick<LiveStandings, 'tellContest'>, now: () => Date) {
  return ({ contestId }: ContestLiveStandingsJobPayload): Promise<BackgroundJobAnswer> => standings.tellContest(contestId, now());
}

/** CONTEST_STANDINGS_MOMENT: tells one live contest one standings email, if still due (#3069). */
export function contestStandingsMomentJobHandler(standings: Pick<LiveStandings, 'tellMoment'>, now: () => Date) {
  return (about: ContestStandingsAbout): Promise<BackgroundJobAnswer> => standings.tellMoment(about, now());
}
