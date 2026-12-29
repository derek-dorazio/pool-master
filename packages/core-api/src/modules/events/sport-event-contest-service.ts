/**
 * The customer contests on one sport event (#1889), for the root admin's Event page: every one,
 * across every league, read-only.
 */
import type { LeagueRepository, SportEventContestReader } from '@poolmaster/shared/db';
import type { SportEventContest } from '@poolmaster/shared/domain';
import type { SportEventService } from './service';

export interface SportEventContestServiceDeps {
  sportEvents: Pick<SportEventService, 'requireEvent'>;
  /** The contests on the event, each naming its league by id. */
  reader: Pick<SportEventContestReader, 'findContests'>;
  /** What those leagues are called. */
  leagues: Pick<LeagueRepository, 'findNames'>;
}

/** Reads every customer contest on one event for the root admin; it writes nothing. */
export class SportEventContestService {
  constructor(private readonly deps: SportEventContestServiceDeps) {}

  /** 404 EVENT_NOT_FOUND for an unknown event; a draft event's contests are listed too (it has none until released). */
  async listContests(sportEventId: string): Promise<SportEventContest[]> {
    await this.deps.sportEvents.requireEvent(sportEventId);
    const contests = await this.deps.reader.findContests(sportEventId);
    const leagues = new Map((await this.deps.leagues.findNames(contests.map((contest) => contest.leagueId))).map((league) => [league.id, league]));
    return contests.flatMap(({ leagueId, ...contest }) => {
      const league = leagues.get(leagueId);
      // A league deleted between the two reads took its contests with it.
      return league === undefined ? [] : [{ ...contest, league }];
    });
  }
}
