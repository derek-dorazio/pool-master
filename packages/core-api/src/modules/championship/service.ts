/**
 * The league championship (#863): every counted contest of every sport, in its championship year
 * (#2021). Each squad's finish is written once, at settlement. While a year is open its points are
 * worked out on read (#2035) from the league's points and championship profiles, every contest x1
 * (#2023). A closed year is read from the rows its close saved and nothing else (#3971).
 *
 * The service writes the finishes and puts each read together from the two readers:
 * `ClosedChampionshipReader`, which cannot reach a finish or a profile, and `OpenChampionshipReader`,
 * which answers for open years only.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { ChampionshipProfileRepository, ChampionshipRepository, LeagueRepository, PointsProfileRepository, SquadRepository } from '@poolmaster/shared/db';
import {
  type ChampionshipProfile,
  type Contest,
  ContestStatus,
  ContestType,
  countsInChampionship,
  type League,
  type PointsProfile,
  type RankedContestEntry,
  type Squad,
  squadContestFinishes,
} from '@poolmaster/shared/domain';
import { ChampionshipLeagueNotFoundError, type ChampionshipYearSummaryView, type ChampionshipYearView, squadChampionshipYearOf, type SquadChampionshipYearView } from './championship-views';
import type { ClosedChampionshipReader } from './closed-championship-reader';
import type { OpenChampionshipReader } from './open-championship-reader';

type ChampionshipLogger = Pick<FastifyBaseLogger, 'debug' | 'info' | 'warn'>;

export interface ChampionshipServiceDeps {
  /** The years that are over, from what their closes saved. */
  closed: ClosedChampionshipReader;
  /** The years still running, from their settled finishes. */
  open: OpenChampionshipReader;
  /** Settlement's write of a contest's finishes, and what the settings page counts of a year. */
  finishes: Pick<ChampionshipRepository, 'replaceContestFinishes' | 'findFinalContestsOfYear' | 'findCupContestIds'>;
  /** The league's profiles and championship name come from its row, read once per request (#1176). */
  leagues: Pick<LeagueRepository, 'findById'>;
  squads: Pick<SquadRepository, 'findAllOfLeague'>;
  pointsProfiles: Pick<PointsProfileRepository, 'findForLeague'>;
  championshipProfiles: Pick<ChampionshipProfileRepository, 'findAll'>;
  logger?: ChampionshipLogger;
}

/** A championship profile, with how many of a year's final contests it counts. */
interface ChampionshipProfileChoiceView {
  profile: ChampionshipProfile;
  countedContestCount: number;
}

/** What a league's championship settings pick from (#2035), counted for one year. */
export interface ChampionshipProfilesView {
  pointsProfiles: PointsProfile[];
  championshipProfiles: ChampionshipProfileChoiceView[];
  /** The year's final contests that can count (squares never do). */
  finalContestCount: number;
}

/** Owns the league championship: the one writer of each squad's stored finish, at settlement. */
export class ChampionshipService {
  constructor(private readonly deps: ChampionshipServiceDeps) {}

  /**
   * The one writer of a contest's squad finishes (#2022): each squad once, from its best entry's
   * frozen place; its points are worked out on read (#2035). Settlement calls
   * it after freezing the places, with the entries it placed, and before completing the contest,
   * so a failure leaves the contest to be settled again. Every write replaces the contest's
   * finishes as its places now stand: a retry after the move to COMPLETED failed, whose places a
   * correction between the tries may have changed, and a Re-settle (18.B) of a COMPLETED contest.
   * A squares contest has no finishing order and writes none. Answers how many it wrote.
   */
  async recordContestFinishes(contest: Pick<Contest, 'id' | 'leagueId' | 'championshipYear' | 'status' | 'contestType'>, ranked: readonly RankedContestEntry[]): Promise<number> {
    if (contest.contestType === ContestType.SQUARES) return 0;
    const resettle = contest.status === ContestStatus.COMPLETED;
    const league = await this.deps.leagues.findById(contest.leagueId);
    if (league === null) {
      this.deps.logger?.warn({ action: 'championship.record.leagueMissing', data: { contestId: contest.id, leagueId: contest.leagueId } }, 'Contest squad finishes not written: the contest\'s league is gone');
      return 0;
    }
    // The contest's own championship year (#2021), never the year it happened to settle in.
    const finishes = squadContestFinishes(ranked).map((finish) => ({
      leagueId: contest.leagueId,
      championshipYear: contest.championshipYear,
      squadId: finish.squadId,
      contestId: contest.id,
      place: finish.place,
      tiedCount: finish.tiedCount,
      rankedEntryCount: finish.rankedEntryCount,
    }));
    const written = await this.deps.finishes.replaceContestFinishes(contest.id, finishes);
    this.deps.logger?.info(
      { action: 'championship.record', data: { contestId: contest.id, leagueId: contest.leagueId, championshipYear: contest.championshipYear, resettle, written } },
      resettle ? 'Rewrote a re-settled contest\'s squad finishes' : 'Wrote a settled contest\'s squad finishes',
    );
    return written;
  }

  /**
   * One year of the league championship: its standings, medal tiles and progress. A closed year's
   * are the ones its close saved; an open one's are worked out from its settled finishes.
   */
  async getYear(leagueId: string, year: number): Promise<ChampionshipYearView> {
    const leagueSquads = await this.deps.squads.findAllOfLeague(leagueId);
    const closed = await this.deps.closed.readYear(leagueId, year, leagueSquads);
    this.deps.logger?.debug({ action: 'championship.year', data: { leagueId, year, isClosed: closed !== null } }, 'Read a championship year');
    return closed ?? this.deps.open.readYear(await this.requireLeague(leagueId, year), year, leagueSquads);
  }

  /** One squad's row of one championship year: a year on its squad page, read as `getYear` reads the whole. */
  async getSquadYear(leagueId: string, squad: Squad, year: number): Promise<SquadChampionshipYearView> {
    const closed = await this.deps.closed.readSquadYear(leagueId, squad, year);
    this.deps.logger?.debug({ action: 'championship.squadYear', data: { leagueId, squadId: squad.id, year, isClosed: closed !== null } }, 'Read a squad\'s championship year');
    if (closed !== null) return closed;
    const [league, leagueSquads] = await Promise.all([this.requireLeague(leagueId, year), this.deps.squads.findAllOfLeague(leagueId)]);
    return squadChampionshipYearOf(await this.deps.open.readYear(league, year, leagueSquads), squad.id);
  }

  /**
   * One squad's row of every year with a counted contest, and of each of `alsoYears`, newest first:
   * a squad's whole history. Its closed years come from the squad's own saved rows; only the open
   * years' finishes are read.
   */
  async getSquadYears(leagueId: string, squad: Squad, alsoYears: readonly number[]): Promise<SquadChampionshipYearView[]> {
    const [league, leagueSquads] = await Promise.all([this.requireLeague(leagueId, null), this.deps.squads.findAllOfLeague(leagueId)]);
    // The closed years first: the open part reads every other year, so a year closing in between is
    // in one of the two.
    const closed = await this.deps.closed.readSquadYears(leagueId, squad, alsoYears);
    const open = await this.deps.open.readYears(league, closed.closedYears, alsoYears, leagueSquads);
    this.deps.logger?.debug({ action: 'championship.squadYears', data: { leagueId, squadId: squad.id, closedYearCount: closed.closedYears.length, openYearCount: open.length } }, 'Read a squad\'s championship years');
    return [...closed.years, ...open.map((year) => squadChampionshipYearOf(year, squad.id))].sort(newestYearFirst);
  }

  private async requireLeague(leagueId: string, year: number | null): Promise<League> {
    const league = await this.deps.leagues.findById(leagueId);
    if (league === null) {
      this.deps.logger?.warn({ action: 'championship.year.leagueNotFound', data: { leagueId, year } }, 'Championship asked for a league that does not exist');
      throw new ChampionshipLeagueNotFoundError(`League ${leagueId} was not found.`);
    }
    return league;
  }

  /**
   * What the league's championship settings pick from (#2035): every points profile it can pick,
   * and every championship profile with how many of `year`'s final contests it would count, so
   * the settings page can warn when "Cup contests" counts none.
   */
  async listProfiles(leagueId: string, year: number): Promise<ChampionshipProfilesView> {
    await this.requireLeague(leagueId, year);
    const [pointsProfiles, championshipProfiles, finalContests, cupContestIds] = await Promise.all([
      this.deps.pointsProfiles.findForLeague(leagueId),
      this.deps.championshipProfiles.findAll(),
      this.deps.finishes.findFinalContestsOfYear(leagueId, year),
      this.deps.finishes.findCupContestIds(leagueId, [year]),
    ]);
    // A squares contest writes no finishes, so it never counts (#2022).
    const countable = finalContests.filter((contest) => contest.contestType !== ContestType.SQUARES);
    this.deps.logger?.debug({
      action: 'championship.profiles',
      data: { leagueId, year, pointsProfileCount: pointsProfiles.length, finalContestCount: countable.length },
    }, 'Listed the championship profiles');
    return {
      pointsProfiles,
      championshipProfiles: championshipProfiles.map((profile) => ({
        profile,
        countedContestCount: countable.filter((contest) => countsInChampionship(profile, contest.id, cupContestIds)).length,
      })),
      finalContestCount: countable.length,
    };
  }

  /**
   * Every year the league has a counted finish in, newest first, with who leads or won it: a closed
   * year's champions are the ones its close saved.
   */
  async listYears(leagueId: string): Promise<ChampionshipYearSummaryView[]> {
    const [league, leagueSquads] = await Promise.all([this.requireLeague(leagueId, null), this.deps.squads.findAllOfLeague(leagueId)]);
    // The closed years first, as `getSquadYears` reads them.
    const closed = await this.deps.closed.readChampions(leagueId, leagueSquads);
    const open = await this.deps.open.readLeaders(league, closed.closedYears, leagueSquads);
    this.deps.logger?.debug({ action: 'championship.years', data: { leagueId, closedYearCount: closed.closedYears.length, openYearCount: open.length } }, 'Listed championship years');
    return [...closed.years, ...open].sort(newestYearFirst);
  }
}

function newestYearFirst(left: { year: number }, right: { year: number }): number {
  return right.year - left.year;
}
