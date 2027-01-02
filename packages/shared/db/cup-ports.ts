import type { ContestStatus, ContestType, Cup, CupCountingContest, CupDefinition, CupStanding } from '../domain';

/** Which cup: one per league, Season and cup definition (#841, #2036). */
export type CupKey = Pick<Cup, 'leagueId' | 'sportLeagueId' | 'sportLeagueSeasonId' | 'cupDefinitionId'>;

/**
 * One of the league's contests in a cup's Season as an open cup's places are worked out from it:
 * what the counting rule (`contestCountsInCup`) reads, since a Season's cups each count only some of
 * its contests, and when it went final. `CupContests` answers it.
 */
export interface CountableCupContest extends CupCountingContest {
  id: string;
  /** The Season whose cups can count it. */
  sportLeagueSeasonId: string;
  name: string;
  status: ContestStatus;
  contestType: ContestType;
  /** When it went COMPLETED; null before. */
  completedAt: Date | null;
}

/** One of the league's contests in a cup's Season as the Cups page lists it. */
export interface OpenCupContest extends CountableCupContest {
  /** When its first event starts. */
  firstEventStartsAt: Date;
}

/** A contest with the league whose cups can count it. */
export interface LeagueCupContest extends CountableCupContest {
  leagueId: string;
}

/** A cup's definition with the Season the cup adds up: what one of a league's cups counts (`contestCountsInCup`). */
export interface CupCountingRule {
  sportLeagueSeasonId: string;
  definition: CupDefinition;
}

/** `CupRepository.crown`'s answer. */
export type CupCrownResult = { status: 'crowned'; cup: Cup } | { status: 'notCrowned' } | { status: 'standingsOutOfDate' };

/**
 * The cups a league has, which contests their definitions count, and the crowning (#841). A cup
 * names its Season by id, and the contests, finishes and slots an open one is worked out from are
 * their owners' (`OpenCupReader` joins them). A crowned cup's pages read `CrownedCupReader`.
 */
export interface CupRepository {
  /**
   * How many cups every league holds on the sport league, of every year. One count.
   * Called by: `SportLeagueService.deleteSportLeague`, which refuses while there is any.
   * Don't use for: one league's cups still open (`countOpenByLeagueYear`).
   */
  countOfSportLeague(sportLeagueId: string): Promise<number>;
  /** The league's cup for the Season and definition, made when it has none: a cup is never set up by hand. */
  ensure(key: CupKey): Promise<Cup>;
  /**
   * The cup definitions with these ids, each with its listed slots and contest types: what each of
   * the open cups a page shows counts, and is called by. One read however many; no ids read nothing.
   * Returns: each definition's own columns, its slots' ids and its contest types.
   * Don't use for: the cups a new contest may need (`findDefinitionsOfSeason`).
   */
  findDefinitions(ids: readonly string[]): Promise<CupDefinition[]>;
  /**
   * Every cup a Season can have, each with its listed slots and contest types: which of them a
   * contest of the Season counts in, to make its cups or to find them.
   * Returns: as `findDefinitions`.
   * Don't use for: the definitions of cups already read (`findDefinitions`).
   */
  findDefinitionsOfSeason(sportLeagueSeasonId: string): Promise<CupDefinition[]>;
  /**
   * What each of the league's cups of these championship years counts, open and crowned: which of
   * its contests are cup contests (#2035), through `CupContests.findIdsCountedInCups`. No years read
   * nothing.
   * Returns: each cup's Season id and its definition; not the cup.
   * Don't use for: the cups (`findByLeagueSeason`, `findOpenByLeagueYear`).
   */
  findCountingRules(leagueId: string, championshipYears: readonly number[]): Promise<CupCountingRule[]>;
  /**
   * The open all-slots cups, of every league, on the Season (#2644): the ones its stated schedule can crown.
   * Don't use for: the cups one slot counts toward (`findOpenCupsCoveringSlot`).
   */
  findOpenAllSlotsCupsOfSeason(sportLeagueSeasonId: string): Promise<Cup[]>;
  /** How many open all-slots cups, of every league, are on the Season (#2644): one count. */
  countOpenAllSlotsCupsOfSeason(sportLeagueSeasonId: string): Promise<number>;
  /**
   * How many of the league's cups of one championship year are OPEN (#2036): the crowning job crowns
   * each once every slot it covers is finished and every contest it counts is final, and the year's
   * close waits for it. One count.
   * Don't use for: the cups (`findOpenByLeagueYear`).
   */
  countOpenByLeagueYear(leagueId: string, championshipYear: number): Promise<number>;
  /**
   * The open cups, of every league, on the Season slot's Season whose definition covers its slot definition.
   * Don't use for: the cups a Season's whole schedule can crown (`findOpenAllSlotsCupsOfSeason`).
   */
  findOpenCupsCoveringSlot(seasonSlotId: string): Promise<Cup[]>;
  /**
   * One cup's own row, open or crowned, for an open cup's page, its crowning job and the plan gate
   * on a cup's own pages, which only a crowned one can need. A request reads it once.
   * Don't use for: the league's open cups (`findOpenByLeagueYear`), or what a crowned cup's pages
   * show (`CrownedCupReader`).
   */
  findById(id: string): Promise<Cup | null>;
  /**
   * The league's cups of one sports league Season, open and crowned, oldest first: which of them a
   * contest counts in (`CupService.cupsCountingContest`).
   * Don't use for: a page of a season's cups (`findOpenByLeagueYear` and `CrownedCupReader`), or one
   * cup (`findById`).
   */
  findByLeagueSeason(leagueId: string, sportLeagueSeasonId: string): Promise<Cup[]>;
  /**
   * The league's open cups of one championship year, oldest first: the ones whose standings are
   * worked out on read.
   * Don't use for: its crowned cups (`CrownedCupReader.findCupsOfYear`), or every year
   * (`findOpenByLeague`).
   */
  findOpenByLeagueYear(leagueId: string, championshipYear: number): Promise<Cup[]>;
  /**
   * The league's open cups of every season, oldest first: the open part of the All years summary and
   * of a squad's whole history, and with their Seasons' contests what the year picker offers.
   * Don't use for: one season (`findOpenByLeagueYear`), or its crowned cups (`CrownedCupReader`).
   */
  findOpenByLeague(leagueId: string): Promise<Cup[]>;
  /**
   * Crowns an OPEN cup: freezes its standings, the points profile they were scored on, its own
   * record of the contests it counted with each squad's points in each (#3971), and the parts of its
   * name: the crowning's Season year and sports league, and its definition's as they read inside
   * the transaction, all in one transaction, written once. Cases:
   * - crowned: the cup, crowned
   * - notCrowned: it was already crowned, or it is gone, so two crownings never both write
   * - standingsOutOfDate: a team the standings name is gone (#3592); nothing written
   */
  crown(cupId: string, crowning: CupCrowningRecord): Promise<CupCrownResult>;
  /**
   * How many crowned cups' saved standings name the squad (#4017): with the closed years' own count
   * (`LeagueChampionshipYearRepository.countSavedHistoryOfSquad`), whether a squad's delete is
   * refused. One count.
   */
  countSavedStandingsOfSquad(squadId: string): Promise<number>;
  /**
   * Deletes every cup of a league under delete, with what a crowned one saved, before the league's
   * squads: a saved standing keeps its squad (#4017). The caller holds the league
   * (`LeagueRepository.holdForDelete`).
   */
  deleteAllOfLeague(leagueId: string): Promise<void>;
}

/** One squad's finish and points in a contest a crowned cup counted, as the crowning writes it (#3971). */
export interface CrownedCupContestFinishRecord {
  squadId: string;
  place: number;
  /** Squads tied at the place, this one included; a squad's own entries never count twice (#4624). */
  tiedCount: number;
  /** Tenths of a point under the profile the cup is crowned on. */
  points: number;
}

/**
 * One final contest a cup counts at its crowning, as the crowning writes it (#3971): `CupContest`
 * and its `CupStandingContest` rows. A contest nobody placed in has no finishes.
 */
export interface CrownedCupContestRecord {
  contestId: string;
  contestName: string;
  contestType: ContestType;
  firstEventStartsAt: Date;
  /** `Contest.endsAt`; null for a contest completed before the time was kept. */
  endedAt: Date | null;
  /** Entries ranked in it; 0 when nobody placed. */
  rankedEntryCount: number;
  finishes: CrownedCupContestFinishRecord[];
}

/** Everything a crowning writes: when, the profile it scored on, the frozen standings and the cup's contests. */
export interface CupCrowningRecord {
  crownedAt: Date;
  pointsProfileId: string;
  /** Its Season's championship year and its sports league's name, which the cup copies as the first parts of its name. */
  championshipYear: number;
  sportLeagueName: string;
  standings: readonly CupStanding[];
  contests: readonly CrownedCupContestRecord[];
}
