/**
 * The reads of a year or a cup that is over (#3971): each from the rows its close or crowning
 * wrote and from nothing else (`rules/domain-model-concepts.md` §1 *A closed year is read from its
 * own record*). One reader per data owner: `ClosedYearReader` over the championship owner's closed
 * years, `CrownedCupReader` over the cups owner's crowned cups. A squad's name is not on those
 * rows, so each answer carries squad ids and the caller names them (`SquadRepository.findAllOfLeague`).
 */

import type { ContestResultCount, ContestType, CupContestResult, CupName, CupStanding } from '../domain';
import type { LeagueChampionshipYearKey, LeagueChampionshipYearStandingRecord } from './championship-ports';
import type { FinishedContest, HistoryContest, SquadTrophyRun, TrophyRun } from './history-contest';

/** A closed championship year as its page shows it. */
export interface ClosedYearChampionship {
  championshipYear: number;
  /** The championship's name as the close copied it. */
  cupName: string;
  /** How many of the year's contests counted in the championship. */
  contestsCounted: number;
  /** Every squad the close placed, best place first. */
  standings: LeagueChampionshipYearStandingRecord[];
}

/** Who won a closed year. */
export interface ClosedYearChampions {
  championshipYear: number;
  /** Whether any squad placed in a counted contest: a year nobody played is listed nowhere. */
  wasPlayed: boolean;
  /** The squads in 1st with points, several on a tie; none when nobody scored. */
  championSquadIds: string[];
}

/** One squad's place in a closed year, as its own page shows it. */
export interface ClosedYearSquadStanding extends Omit<LeagueChampionshipYearStandingRecord, 'squadId'> {
  /** Whether another squad holds the same place. */
  tied: boolean;
}

/** One squad's row of a closed year, with what its page says around it. */
export interface ClosedYearSquadRow {
  championshipYear: number;
  cupName: string;
  contestsCounted: number;
  /** How many squads the close placed. */
  squadCount: number;
  /** 1st place's points, in tenths; 0 when the close placed nobody. */
  leaderPoints: number;
  /** Null for a squad the close did not place. */
  standing: ClosedYearSquadStanding | null;
}

/** A final contest of a closed year, as a contest list that names its winners shows it. */
export interface ClosedYearContest extends FinishedContest {
  championshipCount: ContestResultCount;
  /** The squads that finished 1st, several on a tie; none when nobody placed. */
  winnerSquadIds: string[];
}

/** A final contest of a closed year with one squad's finish in it. */
export interface ClosedYearSquadContest extends ClosedYearContest {
  /** Null when the squad did not place in it. */
  squadFinish: {
    place: number;
    /** Whether another entry shares the place. */
    tied: boolean;
    /** Tenths of a point, as the close scored it. */
    points: number;
  } | null;
}

/** A league's closed championship years, read from what each close wrote. Nothing here answers for an open year. */
export interface ClosedYearReader {
  /**
   * The league's closed years by number, newest first: which years are over, for the Plan page, the
   * All years summary and a squad's all-time medals.
   * Don't use for: whether one year is closed (`LeagueChampionshipYearRepository.isClosed`), or
   * anything a closed year holds (the reads below).
   */
  findYearNumbers(leagueId: string): Promise<number[]>;
  /**
   * One closed year of the championship with every squad's row, or null when the league has not
   * closed that year: the championship page and the year in review.
   * Don't use for: an open year (`ContestFinishRepository.findByLeagueYear`, ranked on read), or one
   * squad's page (`findSquadYear`).
   */
  findChampionship(key: LeagueChampionshipYearKey): Promise<ClosedYearChampionship | null>;
  /**
   * Every closed year of the league with its champions, newest first: the All years list and the
   * record book's championships.
   * Don't use for: an open year's leaders, or a year's whole standings (`findChampionship`).
   */
  findChampions(leagueId: string): Promise<ClosedYearChampions[]>;
  /**
   * One squad's row of one closed year, or null when the league has not closed that year: a year on
   * a squad's page.
   * Don't use for: every year of the squad (`findSquadYears`), or the whole year (`findChampionship`).
   */
  findSquadYear(key: LeagueChampionshipYearKey, squadId: string): Promise<ClosedYearSquadRow | null>;
  /**
   * One squad's row of every closed year of the league, newest first: a squad's whole history.
   * Don't use for: one year (`findSquadYear`).
   */
  findSquadYears(leagueId: string, squadId: string): Promise<ClosedYearSquadRow[]>;
  /**
   * The places the squad finished in over the contests of the named closed years, counted in the
   * championship or not: the closed part of its all-time medals.
   * Don't use for: the open years' (`ContestFinishRepository.findOfOpenYears`, which the page has read).
   */
  findSquadPlaces(leagueId: string, squadId: string, championshipYears: readonly number[]): Promise<number[]>;
  /**
   * Every final contest of one closed year with its winners, in no order, or null when the league
   * has not closed that year: the Championship page's contest list.
   * Don't use for: an open year (`FinalContestReader.findOfYear`), a list that
   * shows no winners (`findFinishedContests`), or one squad's contests (`findSquadCountedContests`,
   * `findSquadEnteredContests`).
   */
  findContests(key: LeagueChampionshipYearKey): Promise<ClosedYearContest[] | null>;
  /**
   * Every final contest of one closed year, each named with its entry counts and not who won it, in
   * no order, or null when the league has not closed that year: Manage contests' History (#4066).
   * Don't use for: an open year (`FinalContestReader.findWithEntryCountsOfYear`), or a list
   * that shows winners or what counted (`findContests`).
   */
  findFinishedContests(key: LeagueChampionshipYearKey): Promise<FinishedContest[] | null>;
  /**
   * The contests of one closed year that counted in the championship and the squad placed in, with
   * `place` only those it finished in that place, in no order, each with its finish; null when the
   * league has not closed that year: a row, or one cell, of the year's finish matrix.
   * Cases:
   * - every-place: every counted contest the squad placed in
   * - one-place: only those it finished in the place named
   * Don't use for: an open year (`FinalContestReader.findPlacedIn`), or contests
   * it only entered (`findSquadEnteredContests`).
   */
  findSquadCountedContests(key: LeagueChampionshipYearKey, squadId: string, place: number | null): Promise<ClosedYearSquadContest[] | null>;
  /**
   * The contests of one closed year the squad entered, placed or not, counted or not, in no order,
   * each with its finish; null when the league has not closed that year: a team's Past contests.
   * Don't use for: an open year (`FinalContestReader.findEntered`), only the newest
   * few (`findSquadLatestContests`), or the finish matrix (`findSquadCountedContests`).
   */
  findSquadEnteredContests(key: LeagueChampionshipYearKey, squadId: string): Promise<ClosedYearSquadContest[] | null>;
  /**
   * The newest `limit` of the contests of one closed year the squad entered, placed or not, each
   * with its finish, the one settled last first and level ones by name; null when the league has
   * not closed that year: the few of a team's past contests My team shows before All.
   * Don't use for: an open year (`FinalContestReader.findLatestEntered`), or the
   * year's whole list (`findSquadEnteredContests`).
   */
  findSquadLatestContests(key: LeagueChampionshipYearKey, squadId: string, limit: number): Promise<ClosedYearSquadContest[] | null>;
  /**
   * The contests of the named closed years that went final at or after the moment, in no order,
   * each with the squad's finish, or none without a squad: League Home's recent finals just after
   * a year closed.
   * Due: a since-window: League Home's recent finals, the contests that went final in the last few days.
   * Don't use for: the open years' (`FinalContestReader.findFinalSince`), or a year's list (`findContests`).
   */
  findContestsFinalSince(leagueId: string, championshipYears: readonly number[], since: Date, squadId: string | null): Promise<ClosedYearSquadContest[]>;
  /**
   * The league's closed years that hold a final contest, newest first: the closed part of the
   * years a list of finished contests offers.
   * Don't use for: every closed year (`findYearNumbers`), or the open ones (`FinalContestReader.findFinalYears`).
   */
  findYearsWithContests(leagueId: string): Promise<number[]>;
  /**
   * The final contests of the named closed years, each with the perpetual trophy its close keyed
   * and its squads' places, squares aside, in the order they settled: the closed part of what the
   * record book, alone, is worked out from.
   * Don't use for: who won each trophy (`findTrophyRuns`), one squad's plates and recurring contests
   * (`findSquadTrophyRuns`), the open years' (`TrophyContests.readHistoryContests`), or
   * a year's list (`findContests`).
   */
  findHistoryContests(leagueId: string, championshipYears: readonly number[]): Promise<HistoryContest[]>;
  /**
   * The final contests of the named closed years that their close keyed to a perpetual trophy, each
   * with who won it, in the order they settled: the closed part of the trophies page.
   * Don't use for: the open years' (`TrophyContests.readTrophyRuns`), the record book,
   * which reads every squad's place (`findHistoryContests`), or one squad's plates
   * and places (`findSquadTrophyRuns`).
   */
  findTrophyRuns(leagueId: string, championshipYears: readonly number[]): Promise<TrophyRun[]>;
  /**
   * The final contests of the named closed years that their close keyed to a perpetual trophy, each
   * with who won it, the squad's finish in it and how many entries were ranked, in the order they
   * settled: the closed part of a squad's plates and recurring contests.
   * Don't use for: the open years' (`TrophyContests.readSquadTrophyRuns`), the
   * trophies page (`findTrophyRuns`), or every squad's place (`findHistoryContests`).
   */
  findSquadTrophyRuns(leagueId: string, squadId: string, championshipYears: readonly number[]): Promise<SquadTrophyRun[]>;
}

/** A crowned cup as screens name and link it: the four parts of its name are the ones its crowning copied. */
export interface CrownedCup {
  id: string;
  sportLeagueId: string;
  championshipYear: number;
  sportLeagueName: string;
  nameKind: CupName;
  /** Null for a cup whose definition had no proper name. */
  properName: string | null;
}

/** One squad's place in a crowned cup. */
export type CrownedCupStanding = Omit<CupStanding, 'cupId'>;

/** A contest a crowned cup counted at its crowning, as the crowning named it. */
export interface CrownedCupContest {
  /** The saved row's id, which orders contests level on time and tells rows apart. */
  id: string;
  /** The contest itself, for the link to its page; null once the contest is gone. */
  contestId: string | null;
  contestName: string;
  contestType: ContestType;
  endedAt: Date | null;
}

/** A crowned cup's whole record, as the Cups page shows it. */
export interface CrownedCupRecord {
  cup: CrownedCup;
  crownedAt: Date;
  /** Best place first. */
  standings: CrownedCupStanding[];
  /** By first event start. A contest with no finishes had no result. */
  contests: Array<CrownedCupContest & {
    firstEventStartsAt: Date;
    /** Each placed squad's place and points in it, best place first. */
    finishes: Array<{ squadId: string; place: number; points: number }>;
  }>;
}

/** A crowned cup's final places, with how many contests it counted. */
export interface CrownedCupStandings {
  cup: CrownedCup;
  contestsCounted: number;
  /** Best place first. */
  standings: CrownedCupStanding[];
}

/** What a crowned cup's standings were worked out from. */
export interface CrownedCupResults {
  pointsProfileId: string;
  contests: CupContestResult[];
}

/** Who won a crowned cup. */
export interface CrownedCupChampions {
  cup: CrownedCup;
  contestsCounted: number;
  /** The squads that took its CHAMPION trophy, several on a tie; none when nobody scored. */
  championSquadIds: string[];
}

/** One squad's row of a crowned cup. */
export interface CrownedCupSquadRow {
  cup: CrownedCup;
  contestsCounted: number;
  /** How many squads the crowning placed. */
  squadCount: number;
  /** Null for a squad the crowning did not place. */
  standing: (Omit<CrownedCupStanding, 'squadId'> & {
    /** Whether another squad holds the same place. */
    tied: boolean;
  }) | null;
}

/** One squad's points in a crowned cup, contest by contest. */
export interface CrownedCupSquadPoints {
  cup: CrownedCup;
  /** The squad's points in the cup, in tenths; 0 for a squad the crowning did not place. */
  points: number;
  /** Every contest that counted, in the order they ended; `finish` is null for one the squad missed. */
  contests: Array<CrownedCupContest & {
    finish: { place: number; tiedCount: number; rankedEntryCount: number; points: number } | null;
  }>;
}

/**
 * A league's crowned cups, read from what each crowning wrote. A list leaves out a cup crowned with
 * no contest in it. Nothing here answers for an open cup, whose standings `CupService` works out
 * from its contests (`CupRepository`).
 */
export interface CrownedCupReader {
  /**
   * The league's crowned cups of one year, each with its standings, contests and every squad's points
   * in each: the Cups page.
   * Don't use for: places without the contests (`findStandingsOfYear`), or one squad's page
   * (`findSquadCupsOfYear`).
   */
  findCupsOfYear(leagueId: string, championshipYear: number): Promise<CrownedCupRecord[]>;
  /**
   * The league's crowned cups of one year with every squad's place: the year in review, sent to
   * each squad once the year has closed.
   * Don't use for: the Cups page, which shows the contests (`findCupsOfYear`).
   */
  findStandingsOfYear(leagueId: string, championshipYear: number): Promise<CrownedCupStandings[]>;
  /**
   * Every crowned cup of the league with its champions: the All years summary.
   * Don't use for: a cup's other places (`findStandingsOfYear`).
   */
  findChampions(leagueId: string): Promise<CrownedCupChampions[]>;
  /**
   * One squad's row of each crowned cup of one year: a year on a squad's page.
   * Don't use for: every year (`findSquadCups`).
   */
  findSquadCupsOfYear(leagueId: string, squadId: string, championshipYear: number): Promise<CrownedCupSquadRow[]>;
  /**
   * One squad's row of every crowned cup of the league: a squad's whole history.
   * Don't use for: one year (`findSquadCupsOfYear`).
   */
  findSquadCups(leagueId: string, squadId: string): Promise<CrownedCupSquadRow[]>;
  /**
   * One squad's points in one crowned cup of the league, contest by contest; null when the league has
   * no crowned cup of that id, an open one included.
   * Don't use for: every squad's points (`findCupsOfYear`).
   */
  findSquadPoints(cup: { leagueId: string; cupId: string }, squadId: string): Promise<CrownedCupSquadPoints | null>;
  /**
   * The championship year of one crowned cup; null for an open cup or none: the plan gate on a cup's
   * own pages, which asks whether that year is closed. An open cup's year never is: a year closes
   * only once its cups are crowned.
   */
  findYearOf(cupId: string): Promise<number | null>;
  /**
   * What one crowned cup's crowning worked its standings out from: the points profile it scored on
   * and each contest's results, in no order. The cup's own job compares them with the same worked
   * out now, to tell a correction since (#4542). Null for an open cup or none. A contest whose row
   * is gone is left out: nothing can correct it.
   * Don't use for: a page (`findCupsOfYear`, `findSquadPoints`).
   */
  findCrowningResults(cupId: string): Promise<CrownedCupResults | null>;
}
