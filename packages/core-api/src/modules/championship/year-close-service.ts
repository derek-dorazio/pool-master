/**
 * The year-end job (#2021, #2666): closes one league's championship year, once. The hourly year
 * check (`year-settle-service.ts`) queues it only after the year's settle date, with every contest
 * the year counts final. The job checks again as it runs: every counted contest final and every
 * cup of the year crowned (#2036). The close freezes the league's profiles (#2035) and writes the
 * closed year's whole record in one write (#2666, #3971): each squad's final place and tallies,
 * every final contest with its names as they stand, its recurring-contest key and each squad's
 * finish and points. From then on the year's pages read those rows and never a contest, an entry,
 * a Season or an event. It says the year closed (LEAGUE_CHAMPIONSHIP_YEAR_CLOSED), whose follow-up,
 * the year in review, lands in the same write. Never reopened, and never written again.
 */

import type { ChampionshipProfileRepository, ContestYearReader, CupRepository, LeagueChampionshipYearKey, LeagueChampionshipYearRecord, LeagueChampionshipYearRepository, LeagueRepository, PointsProfileRepository, SquadRepository } from '@poolmaster/shared/db';
import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import { DomainEventType } from '../domain-events/domain-event';
import type { DomainEvents } from '../domain-events/domain-events';
import type { CupContests } from '../cups/cup-contests';
import type { TrophyContests } from './trophy-contests';
import type { CloseLeagueChampionshipYearJobPayload } from './year-close-job-requests';
import { yearCloseRecordOf } from './year-close-record';

export interface ChampionshipYearCloseServiceDeps {
  /** Whether the year is closed already, and the close's one write. */
  years: Pick<LeagueChampionshipYearRepository, 'isClosed' | 'close'>;
  /** Whether the year has a contest, and one not final yet. */
  contestYears: Pick<ContestYearReader, 'countOfYear'>;
  /** Whether a cup of the year is still to crown. */
  cups: Pick<CupRepository, 'countOpenByLeagueYear'>;
  /** The year's final contests, as the record copies them. */
  contests: Pick<TrophyContests, 'readCloseContests'>;
  squads: Pick<SquadRepository, 'findAllOfLeague'>;
  /** The league's row: its lock, which a Re-settle of its contests waits on or is waited for (#4017), and the two profiles and the championship name it has at the close, which the close freezes. */
  leagues: Pick<LeagueRepository, 'findById' | 'lockForYearClose'>;
  /** The league's points profile, which scores each finish. */
  pointsProfiles: Pick<PointsProfileRepository, 'findByIds'>;
  /** The league's championship profile, which says which contests count. */
  championshipProfiles: Pick<ChampionshipProfileRepository, 'findByIds'>;
  /** The year's contests a cup counts, for a championship on Cup contests and each contest's cup mark. */
  cupContests: Pick<CupContests, 'findIdsCountedInCups'>;
  /** The close's follow-ups (#2666): the year in review. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  now: Clock;
  logger?: Pick<FastifyBaseLogger, 'debug' | 'info'>;
}

/** How many years a run closed, as a job answers. */
export interface YearCloseResult {
  changedCount: number;
}

/** The one writer of a league's closed championship years; closes a year once, when it is over. */
export class ChampionshipYearCloseService {
  private readonly now: Clock;

  constructor(private readonly deps: ChampionshipYearCloseServiceDeps) {
    this.now = deps.now;
  }

  /** The CLOSE_LEAGUE_CHAMPIONSHIP_YEAR job. */
  async closeJobYear(payload: CloseLeagueChampionshipYearJobPayload): Promise<YearCloseResult> {
    return { changedCount: await this.closeYear(payload) ? 1 : 0 };
  }

  /**
   * Closes one league's year when nothing holds it open; false when it stays open, and when it was
   * closed already, which a close never undoes. The close stores the year's record in the same
   * write. False too when the league is gone. The league's row lock comes first (#4017), so nothing
   * the record copies is settled again, and the league's profiles and name stay as they are,
   * between its reads and its write.
   */
  async closeYear(key: LeagueChampionshipYearKey): Promise<boolean> {
    if (!(await this.deps.leagues.lockForYearClose(key.leagueId))) {
      this.deps.logger?.info({ action: 'championship.year.leagueGone', data: key }, 'Championship year not closed: its league is gone');
      return false;
    }
    if (await this.deps.years.isClosed(key)) return false;
    const now = this.now();
    const [contests, uncrownedCupCount] = await Promise.all([this.deps.contestYears.countOfYear(key, now), this.deps.cups.countOpenByLeagueYear(key.leagueId, key.championshipYear)]);
    const state = { ...contests, uncrownedCupCount };
    if (state.contestCount === 0 || state.unfinishedContestCount > 0 || state.uncrownedCupCount > 0) {
      this.deps.logger?.debug({ action: 'championship.year.open', data: { ...key, ...state } }, 'Championship year still open');
      return false;
    }
    const record = await this.recordOf(key);
    const followUps = await this.deps.domainEvents.collect({ type: DomainEventType.LEAGUE_CHAMPIONSHIP_YEAR_CLOSED, ...key });
    if (!(await this.deps.years.close(key, now, record, followUps.jobs))) {
      this.deps.logger?.info({ action: 'championship.year.notClosed', data: key }, 'Championship year not closed by this run: it was closed already');
      return false;
    }
    followUps.queued();
    this.deps.logger?.info({ action: 'championship.year.closed', data: { ...key, closedAt: now, squadCount: record.standings.length, contestCount: record.contests.length } }, 'Closed a championship year');
    return true;
  }

  /** The year's record as it stands (`yearCloseRecordOf`), under the league's profiles; its league is held (`closeYear`), so it is there. */
  private async recordOf(key: LeagueChampionshipYearKey): Promise<LeagueChampionshipYearRecord> {
    const league = await this.deps.leagues.findById(key.leagueId);
    if (league === null) throw new Error(`League ${key.leagueId} was gone while its close held it.`);
    const [pointsProfiles, championshipProfiles, cupContestIds, squads, contests] = await Promise.all([
      this.deps.pointsProfiles.findByIds([league.platformPointsProfileId]),
      this.deps.championshipProfiles.findByIds([league.platformChampionshipProfileId]),
      this.deps.cupContests.findIdsCountedInCups(key.leagueId, [key.championshipYear]),
      this.deps.squads.findAllOfLeague(key.leagueId),
      this.deps.contests.readCloseContests(key),
    ]);
    const points = pointsProfiles.at(0);
    const championship = championshipProfiles.at(0);
    // A profile a league names is never deleted while named, so a missing one is a broken row.
    if (points === undefined || championship === undefined) throw new Error(`League ${league.id} names a points or championship profile that was not found.`);
    return yearCloseRecordOf({ profiles: { points, championship }, cupName: league.cupName, cupContestIds, squads, contests });
  }
}
