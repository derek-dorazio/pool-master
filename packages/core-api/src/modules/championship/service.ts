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
import type { ChampionshipProfileRepository, ContestFinishRepository, FinalContestReader, LeagueRepository, PointsProfileRepository, SquadRepository } from '@poolmaster/shared/db';
import {
  type ChampionshipProfile,
  CodedError,
  type Contest,
  ContestStatus,
  countsInChampionship,
  type League,
  type LeaguePointsChoice,
  type PlatformPointsProfile,
  pointsChoiceOf,
  type RankedContestEntry,
  type Squad,
  squadContestFinishes,
} from '@poolmaster/shared/domain';
import type { CupContests } from '../cups/cup-contests';
import { type ChampionshipYearSummaryView, type ChampionshipYearView, type SquadChampionshipYearPlaceView, type SquadChampionshipYearView, squadPlaceInYear } from './championship-views';
import type { ClosedChampionshipReader, ClosedSquadYears, ClosedYearSummaries } from './closed-championship-reader';
import { type OpenChampionshipReader, openYearLeaders, type OpenYears, openYearsStandings, playedYearsOf } from './open-championship-reader';

type ChampionshipLogger = Pick<FastifyBaseLogger, 'debug' | 'info' | 'warn'>;

export interface ChampionshipServiceDeps {
  /** The years that are over, from what their closes saved. */
  closed: ClosedChampionshipReader;
  /** The years still running, from their settled finishes. */
  open: OpenChampionshipReader;
  /** Settlement's write of a contest's finishes. */
  finishes: Pick<ContestFinishRepository, 'replaceContestFinishes'>;
  /** A year's final contests, and which of them count in cups: what the settings page counts. */
  finalContests: Pick<FinalContestReader, 'findOfYear'>;
  cupContests: Pick<CupContests, 'findIdsCountedInCups'>;
  /** The league's profiles and championship name come from its row, read once per request (#1176). */
  leagues: Pick<LeagueRepository, 'findById'>;
  squads: Pick<SquadRepository, 'findAllOfLeague'>;
  pointsProfiles: Pick<PointsProfileRepository, 'findPlatform' | 'findByIds'>;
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
  pointsProfiles: PlatformPointsProfile[];
  /** The points the league is on now. */
  currentPoints: LeaguePointsChoice;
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
   * A contest whose type ranks no entries (squares) writes none. Answers how many it wrote.
   */
  async recordContestFinishes(contest: Pick<Contest, 'id' | 'leagueId' | 'championshipYear' | 'status' | 'typeDefinition'>, ranked: readonly RankedContestEntry[]): Promise<number> {
    if (!contest.typeDefinition.ranksEntries) return 0;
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
    return closed ?? this.getOpenYear(await this.deps.open.loadYear(await this.requireLeague(leagueId, year), year, leagueSquads), year);
  }

  /**
   * What the league's open years are worked out from (`OpenYears`), read once for a history page
   * and handed to every read on it, the cups' too (#3983). `closedYears` are the years the page read
   * from what their closes saved, so a year closing meanwhile is in one part.
   * Don't use for: one year (`loadOpenYear`).
   */
  async loadOpenYears(leagueId: string, closedYears: readonly number[], leagueSquads: readonly Squad[]): Promise<OpenYears> {
    return this.deps.open.loadYears(await this.requireLeague(leagueId, null), closedYears, leagueSquads);
  }

  /**
   * What one open year is worked out from: a year still running on a team's history page, handed to every read on it.
   * Don't use for: every open year (`loadOpenYears`).
   */
  async loadOpenYear(leagueId: string, year: number, leagueSquads: readonly Squad[]): Promise<OpenYears> {
    return this.deps.open.loadYear(await this.requireLeague(leagueId, year), year, leagueSquads);
  }

  /** One open year, from what was read of it: its standings, medal tiles and progress. */
  async getOpenYear(openYear: OpenYears, year: number): Promise<ChampionshipYearView> {
    return this.deps.open.readYear(openYear, year);
  }

  /**
   * One squad's row of a closed year, null when the league has not closed it: a year on its squad page.
   * Don't use for: an open year (`getOpenYear`), or every year (`listClosedSquadYears`).
   */
  async getClosedSquadYear(leagueId: string, squad: Squad, year: number): Promise<SquadChampionshipYearView | null> {
    return this.deps.closed.readSquadYear(leagueId, squad, year);
  }

  /** One squad's row of every closed year, and which of them were played: the closed part of its whole history, which `getSquadYears` completes. */
  async listClosedSquadYears(leagueId: string, squad: Squad): Promise<ClosedSquadYears> {
    return this.deps.closed.readSquadYears(leagueId, squad);
  }

  /**
   * One squad's row of every year with a counted contest, and of each of `cupYears`, newest first:
   * a squad's whole history, from its closed years and the open ones already read. It reads nothing.
   * Don't use for: one year's page (`getClosedSquadYear`, `getOpenYear`), which says what is still to go.
   */
  getSquadYears(closed: ClosedSquadYears, openYears: OpenYears, squad: Squad, cupYears: ReadonlySet<number>): SquadChampionshipYearPlaceView[] {
    const closedYears = new Set(closed.years.map((row) => row.year));
    const open = openYearsStandings(openYears, [...new Set([...playedYearsOf(openYears), ...cupYears])].filter((year) => !closedYears.has(year)));
    this.deps.logger?.debug({ action: 'championship.squadYears', data: { leagueId: openYears.leagueId, squadId: squad.id, closedYearCount: closed.years.length, openYearCount: open.length } }, 'Read a squad\'s championship years');
    return [
      ...closed.years.filter((row) => closed.playedYears.has(row.year) || cupYears.has(row.year)),
      ...open.map((year) => squadPlaceInYear(year, squad.id)),
    ].sort(newestYearFirst);
  }

  private async requireLeague(leagueId: string, year: number | null): Promise<League> {
    const league = await this.deps.leagues.findById(leagueId);
    if (league === null) {
      this.deps.logger?.warn({ action: 'championship.year.leagueNotFound', data: { leagueId, year } }, 'Championship asked for a league that does not exist');
      throw new CodedError('LEAGUE_NOT_FOUND', `League ${leagueId} was not found.`);
    }
    return league;
  }

  /**
   * What the league's championship settings pick from (#2035): every points profile it can pick,
   * the points it is on now, and every championship profile with how many of `year`'s final contests it would count, so
   * the settings page can warn when "Cup contests" counts none.
   */
  async listProfiles(leagueId: string, year: number): Promise<ChampionshipProfilesView> {
    const { platformPointsProfileId } = await this.requireLeague(leagueId, year);
    const [pointsProfiles, [current], championshipProfiles, finalContests, cupContestIds] = await Promise.all([
      this.deps.pointsProfiles.findPlatform(),
      this.deps.pointsProfiles.findByIds([platformPointsProfileId]),
      this.deps.championshipProfiles.findAll(),
      this.deps.finalContests.findOfYear(leagueId, year),
      this.deps.cupContests.findIdsCountedInCups(leagueId, [year]),
    ]);
    // A foreign key holds the league to a profile that exists.
    if (current === undefined) throw new Error(`Points profile ${platformPointsProfileId} of league ${leagueId} was not found.`);
    // A contest whose type ranks no entries writes no finishes, so it never counts (#2022).
    const countable = finalContests.filter((contest) => contest.typeDefinition.ranksEntries);
    this.deps.logger?.debug({
      action: 'championship.profiles',
      data: { leagueId, year, pointsProfileCount: pointsProfiles.length, finalContestCount: countable.length },
    }, 'Listed the championship profiles');
    return {
      pointsProfiles,
      currentPoints: pointsChoiceOf(current),
      championshipProfiles: championshipProfiles.map((profile) => ({
        profile,
        countedContestCount: countable.filter((contest) => countsInChampionship(profile, contest.id, cupContestIds)).length,
      })),
      finalContestCount: countable.length,
    };
  }

  /**
   * The league's closed years with their champions, and which of its years are closed: the closed
   * part of the All years list, and the record book's championships.
   */
  async listClosedYears(leagueId: string, leagueSquads: readonly Squad[]): Promise<ClosedYearSummaries> {
    return this.deps.closed.readChampions(leagueId, leagueSquads);
  }

  /** The open years with a counted finish and who leads each, from what was read of them: the open part of the All years list. */
  listOpenYears(openYears: OpenYears): ChampionshipYearSummaryView[] {
    return openYearLeaders(openYears);
  }
}

function newestYearFirst(left: { year: number }, right: { year: number }): number {
  return right.year - left.year;
}
