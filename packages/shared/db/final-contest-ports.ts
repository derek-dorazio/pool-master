/**
 * A league's own contests as its championship, its history and its cups ask about them (#3998): the
 * contests owner's readers. Each answers from the contests' own tables and names a Season, a Season
 * slot or a squad by its id; what those are called is asked of their owners by whoever joins them
 * (`OpenHistoryReader`, `TrophyContests`, `CupContests`).
 */
import type { ContestStatus, ContestType, TemplateCoverageMode, UnfinishedContest } from '../domain';
import type { LeagueChampionshipYearKey } from './championship-ports';

/** A contest that went final, as a contest list names it (#837). */
export interface FinalContest {
  id: string;
  name: string;
  contestType: ContestType;
  /** The Season its events are in, whose sports league a list names it by. */
  sportLeagueSeasonId: string;
  /** When it went final: its end, or for a contest with no end the time it settled; null when it has neither. */
  completedAt: Date | null;
  /** The championship year it counts in (#2021), whenever it went final. */
  championshipYear: number;
}

/** A final contest with how many entries it had, placed or not. */
export interface FinalContestWithEntryCount extends FinalContest {
  completedAt: Date;
  entryCount: number;
}

/** A final contest with what its perpetual trophy is worked out from (`trophyKeyOf`): its setup and the Season slots it covers. */
export interface FinalContestSetup {
  id: string;
  name: string;
  contestType: ContestType;
  sportLeagueSeasonId: string;
  /** `Contest.endsAt`; null for a contest completed before the time was kept. */
  endedAt: Date | null;
  /** `Contest.settledAt`: when it completed. */
  settledAt: Date;
  /** The setup it was made from; null for a contest made from none, which earns no trophy. */
  template: { id: string; name: string; coverageMode: TemplateCoverageMode } | null;
  /** The Season slots it covers, in no order. */
  seasonSlotIds: string[];
}

/** A final contest with what a year's close copies of its entries (#3971). */
export interface FinalContestSetupWithEntries extends FinalContestSetup {
  /** How many entries it has, placed or not. */
  entryCount: number;
  /** The squads with an entry in it, each once. */
  enteredSquadIds: string[];
}

/**
 * A league's completed contests of its open championship years. A closed year's are
 * `ClosedYearReader`'s, so a read that spans years is told which ones to leave out.
 */
export interface FinalContestReader {
  /**
   * The league's completed contests of one open championship year, however late they went final
   * (#837, #2021), in no order: the Championship page's contest list, and what each championship
   * profile would count.
   * Returns: each contest's own columns; no entries and no finishes.
   * Don't use for: a closed year (`ClosedYearReader.findContests`), a list that shows how many
   * entered (`findWithEntryCountsOfYear`), one squad's contests (`findPlacedIn`, `findEntered`), or
   * League Home's recent finals (`findFinalSince`).
   */
  findOfYear(leagueId: string, championshipYear: number): Promise<FinalContest[]>;
  /**
   * The league's completed contests of one open championship year with how many entries each had, in
   * no order: Manage contests' History (#4066).
   * Returns: each contest's own columns and one count of its entries.
   * Don't use for: a closed year (`ClosedYearReader.findFinishedContests`), or a list that shows no
   * entry count (`findOfYear`).
   */
  findWithEntryCountsOfYear(leagueId: string, championshipYear: number): Promise<FinalContestWithEntryCount[]>;
  /**
   * The completed contests of one open championship year the squad placed in, with `place` only
   * those it finished in that place: a row, or one cell, of the finish matrix, before the league's
   * championship profile says which count.
   * Returns: each contest's own columns; not the finish.
   * Cases:
   * - every-place: every contest the squad placed in
   * - one-place: only those it finished in the place named
   * Don't use for: a closed year (`ClosedYearReader.findSquadCountedContests`), or the contests it
   * entered without placing (`findEntered`).
   */
  findPlacedIn(leagueId: string, championshipYear: number, squadId: string, place: number | null): Promise<FinalContest[]>;
  /**
   * The completed contests of one open championship year the squad has an entry in, placed or not
   * (#2022): a team's Past contests.
   * Returns: each contest's own columns; not the entry.
   * Don't use for: a closed year (`ClosedYearReader.findSquadEnteredContests`), only the newest few
   * (`findLatestEntered`), or the ones it placed in (`findPlacedIn`).
   */
  findEntered(leagueId: string, championshipYear: number, squadId: string): Promise<FinalContest[]>;
  /**
   * The newest `limit` of the completed contests of one open championship year the squad has an
   * entry in, placed or not, the one settled last first and level ones by name: the few of a team's
   * past contests My team shows before All.
   * Returns: each contest's own columns; not the entry.
   * Don't use for: a closed year (`ClosedYearReader.findSquadLatestContests`), or the year's whole
   * list (`findEntered`).
   */
  findLatestEntered(leagueId: string, championshipYear: number, squadId: string, limit: number): Promise<FinalContest[]>;
  /**
   * The league's completed contests that went final at or after the moment, of every championship
   * year but the closed ones named (#3135): League Home's recent finals, whose closed part is
   * `ClosedYearReader.findContestsFinalSince`.
   * Returns: each contest's own columns; no entries and no finishes.
   * Due: a since-window: League Home's recent finals, the contests that went final in the last few days.
   * Don't use for: one year's contests (`findOfYear`).
   */
  findFinalSince(leagueId: string, since: Date, closedYears: readonly number[]): Promise<FinalContest[]>;
  /**
   * The championship years a contest of the league went final in, newest first, but the closed ones
   * named: the open part of the years a list of finished contests offers.
   * Returns: year numbers.
   * Don't use for: the closed ones (`ClosedYearReader.findYearsWithContests`).
   */
  findFinalYears(leagueId: string, closedYears: readonly number[]): Promise<number[]>;
  /**
   * How many entries each contest named has (#2022), keyed by contest id; a contest with none is
   * left out: the field of an open year's squares contest, which writes no finishes.
   * Returns: one count a contest.
   * Don't use for: a closed year's contests, whose close saved the count (`ClosedYearReader.findContests`).
   */
  countEntries(contestIds: readonly string[]): Promise<ReadonlyMap<string, number>>;
  /**
   * When each contest named settled, keyed by contest id; one not settled is left out: the order the
   * championship's finishes of the open years run in, since a finish's time is its contest's.
   * Called by: `OpenChampionshipReader`.
   * Returns: one time a contest.
   * Don't use for: contests a list already read, which carry their own time (`FinalContest.completedAt`).
   */
  findSettledTimes(contestIds: readonly string[]): Promise<ReadonlyMap<string, Date>>;
  /**
   * The league's completed contests of every championship year but the closed ones named, squares
   * aside, each with its setup and the slots it covers, in the order they settled: the open part of
   * the trophies, the record book and a squad's recurring contests, which `TrophyContests` joins
   * the names and finishes to.
   * Returns: each contest's own columns, its setup's and the ids of its slots; no entries.
   * Don't use for: a year's close (`findSetupsWithEntriesOfYear`), or a contest list (`findOfYear`).
   */
  findSetupsOfOpenYears(leagueId: string, closedYears: readonly number[]): Promise<FinalContestSetup[]>;
  /**
   * The league's completed contests of one championship year, squares too, each with its setup, the
   * slots it covers and who entered, in the order they settled: what the year's close copies of them
   * (#3971), once, in the close's unit of work, through `TrophyContests`.
   * Returns: each contest's own columns, its setup's, the ids of its slots and its entries' squads.
   * Don't use for: a page or a list (`findSetupsOfOpenYears`, `findOfYear`).
   */
  findSetupsWithEntriesOfYear(key: LeagueChampionshipYearKey): Promise<FinalContestSetupWithEntries[]>;
}

/** One of a championship year's Seasons the league has a counted contest in. */
export interface ContestYearSeason {
  championshipYear: number;
  sportLeagueSeasonId: string;
}

/** A championship year with a counted contest in a status: one row a year and status. */
export interface ContestYearStatus {
  championshipYear: number;
  status: ContestStatus;
}

/** A contest a championship year counts that is not final yet, in any league. */
export interface ChampionshipYearUnfinishedContest extends UnfinishedContest {
  leagueId: string;
  sportLeagueSeasonId: string;
}

/** How many of a league's contests hold one championship year. */
export interface ContestYearCounts {
  /** The league's contests in the year, drafts that can never open aside. */
  contestCount: number;
  /** Of those, the ones not yet final. */
  unfinishedContestCount: number;
}

/**
 * Which championship years contests hold, and hold open (#2021): what the calendar, the current
 * year, the year check and a year's close are worked out from. A draft that can never open
 * (`neverOpeningDraft`) holds no year.
 */
export interface ContestYearReader {
  /**
   * How many of the league's contests are open or live, which count once final, in each of the years
   * named; a year with none is left out: "3 to go" on the open years' standings.
   * Returns: one count a year.
   * Don't use for: whether a year can close (`countOfYear`), which counts its drafts too.
   */
  countToGo(leagueId: string, championshipYears: readonly number[]): Promise<ReadonlyMap<number, number>>;
  /**
   * The Seasons the league has a counted contest in, by championship year, of every year but the
   * closed ones named: the open years of its calendar, and the Seasons that hold each open.
   * Returns: one row a year and Season; never the contests.
   * Due: a draft's covered slot lock passes (#3078): the lock is a time no status holds, and the draft stops counting then.
   * Don't use for: the year the league is in now (`findOpenYearStatuses`).
   */
  findOpenYearSeasons(leagueId: string, closedYears: readonly number[], now: Date): Promise<ContestYearSeason[]>;
  /**
   * The league's counted contests not yet final, of every championship year but the closed ones
   * named, oldest first: what its calendar names as holding each open year.
   * Returns: each contest's own columns.
   * Due: a draft's covered slot lock passes, as in `findOpenYearSeasons`.
   * Don't use for: every league's (`findUnfinishedOfYears`).
   */
  findUnfinished(leagueId: string, closedYears: readonly number[], now: Date): Promise<UnfinishedContest[]>;
  /**
   * The championship years the league has a counted contest in and the statuses it has them in, but
   * the closed years named: the year the league is in now (`currentChampionshipYear`).
   * Returns: one row a year and status; never the contests.
   * Due: a draft's covered slot lock passes, as in `findOpenYearSeasons`.
   * Don't use for: the calendar (`findOpenYearSeasons`, `findUnfinished`).
   */
  findOpenYearStatuses(leagueId: string, closedYears: readonly number[], now: Date): Promise<ContestYearStatus[]>;
  /**
   * How many of the league's contests are in one year, and how many of them are not final: whether
   * the year's close may run.
   * Returns: two counts.
   * Due: a draft's covered slot lock passes, as in `findOpenYearSeasons`: the draft stops holding the year open then.
   * Don't use for: the contests a page shows still to go (`countToGo`).
   */
  countOfYear(key: LeagueChampionshipYearKey, now: Date): Promise<ContestYearCounts>;
  /**
   * The years' counted contests not yet final, in every league, oldest first: one read however many
   * years, for the hourly year check and the root admin's Championship years page.
   * Returns: each contest's own columns, its league and Season by id.
   * Due: a draft's covered slot lock passes, as in `findOpenYearSeasons`.
   * Don't use for: one league's (`findUnfinished`).
   */
  findUnfinishedOfYears(championshipYears: readonly number[], now: Date): Promise<ChampionshipYearUnfinishedContest[]>;
  /**
   * The leagues with a final contest in the year whose year has not closed yet; asked by the year
   * check once none is unfinished.
   * Returns: league ids.
   */
  findLeaguesToClose(championshipYear: number): Promise<string[]>;
}

/**
 * One of a league's contests as a cup's counting rule reads it (`contestCountsInCup`), its slots by
 * id: `CupContests` asks the sport catalog which definition each plays.
 */
export interface CupContestRow {
  id: string;
  leagueId: string;
  championshipYear: number;
  sportLeagueSeasonId: string;
  name: string;
  status: ContestStatus;
  contestType: ContestType;
  /** Whether its setup can count in a cup (#2036); false for a contest made from none. */
  countsInCups: boolean;
  /** The Season slots it covers, in no order. */
  seasonSlotIds: string[];
  /** When it went COMPLETED; null before. */
  completedAt: Date | null;
}

/**
 * The contests a league's cups can count. Each has an event on a slot it covers: a contest with
 * none yet has no start, so no cup lists it.
 */
export interface CupContestReader {
  /**
   * One contest in any status, a draft too; null when it is gone or has no event yet: which cups it
   * counts in, to make them or crown them.
   * Called by: `CupContests.findContest`.
   * Returns: the contest's own columns and the ids of its slots.
   * Don't use for: a league's cup contests (`findOfSeasons`).
   */
  findContest(contestId: string): Promise<CupContestRow | null>;
  /**
   * The league's contests of the Seasons named, drafts left out, in no order: every one, which
   * `CupContests` narrows to those a cup's definition counts. One read however many Seasons.
   * Returns: each contest's own columns and the ids of its slots.
   * Don't use for: one contest (`findContest`), the years alone (`findListedYears`), or a crowned
   * cup's contests (`CrownedCupReader`).
   */
  findOfSeasons(leagueId: string, sportLeagueSeasonIds: readonly string[]): Promise<CupContestRow[]>;
  /**
   * The championship years, newest first, of the Seasons named that the league has a contest in,
   * drafts left out: the open cups' part of the year picker.
   * Returns: year numbers.
   * Don't use for: the contests (`findOfSeasons`).
   */
  findListedYears(leagueId: string, sportLeagueSeasonIds: readonly string[]): Promise<number[]>;
}
