import type {
  ContestStatus,
  Cup,
  EventNameFields,
  CupCountingContest,
  CupDefinition,
  CupStanding,
  ContestType,
  SeasonScheduleState,
  SeasonSlotStatus,
  SquadContestFinish,
} from '../domain';

/** Which cup: one per league, Season and cup definition (#841, #2036). */
export type CupKey = Pick<Cup, 'leagueId' | 'championshipYear' | 'sportLeagueId' | 'cupDefinitionId'>;

/**
 * One of the league's contests in a cup's Season as an open cup's places are worked out from it:
 * what the counting rule (`contestCountsInCup`) reads, since a Season's cups each count only some of
 * its contests, and when it went final.
 */
export interface CountableCupContest extends CupCountingContest {
  id: string;
  status: ContestStatus;
  contestType: ContestType;
  /** When it went COMPLETED; null before. */
  completedAt: Date | null;
}

/** One of the league's contests in a cup's Season as the Cups page lists it. */
export interface OpenCupContest extends CountableCupContest {
  name: string;
  /** When its first event starts. */
  firstEventStartsAt: Date;
}

/** One of the league's contests, with the Season whose cups can count it. */
export interface LeagueCupContest {
  leagueId: string;
  championshipYear: number;
  sportLeagueId: string;
  contest: OpenCupContest;
}

/**
 * One squad's finish in a settled contest as the cup scores it: the championship's row for it
 * (#863), written once at settlement, so the cup and the championship read the same finish.
 */
export interface CupContestFinish extends SquadContestFinish {
  contestId: string;
}

/**
 * One real Season slot a cup's definition can cover (#2036): what crowning waits on and when a cup
 * is expected to crown. Test slots are left out; no cup waits on them.
 */
export interface CupSeasonSlot {
  /** Its slot definition, which a LISTED_SLOTS cup lists. */
  slotDefinitionId: string;
  status: SeasonSlotStatus;
  /** When its last Game ends, else its published window's end; null while neither is known. */
  endsAt: Date | null;
  /** The calendar day it is played until ("2026-02-08"), when its end states that day alone; null when it states a time, or nothing. */
  lastDay: string | null;
  /** The name of the event that plays it ("Tour Championship"), a week event's by its parts (#2314); null before one is made. */
  event: EventNameFields | null;
}

/**
 * A Season as a cup's crowning reads it (#2644): whether its schedule is complete, and its real
 * slots. An all-slots cup crowns only once the schedule is complete and every slot has finished.
 */
export interface CupSeason {
  sportLeagueId: string;
  championshipYear: number;
  /** Whether its schedule is complete (`SportLeagueSeason.scheduleState`); null while no source has said. */
  scheduleState: SeasonScheduleState | null;
  slots: CupSeasonSlot[];
}

/** `CupRepository.crown`'s answer. */
export type CupCrownResult = { status: 'crowned'; cup: Cup } | { status: 'notCrowned' } | { status: 'standingsOutOfDate' };

/**
 * The cups a league has, what an open cup's standings are worked out from, and the crowning (#841).
 * A crowned cup's pages read `CrownedCupReader`.
 */
export interface CupRepository {
  /** The league's cup for the Season and definition, made when it has none: a cup is never set up by hand. */
  ensure(key: CupKey): Promise<Cup>;
  /** The cups the sport leagues' Seasons can have, each with its listed slots and contest types. */
  findDefinitions(sportLeagueIds: readonly string[]): Promise<CupDefinition[]>;
  /**
   * The sport leagues' Seasons, each with whether its schedule is complete and its real slots with
   * their status and end (#2644): what a cup's crowning waits on. Every slot of each Season, which
   * the service narrows to the ones a cup covers. One read; a Season not found is left out.
   */
  findSeasons(seasons: ReadonlyArray<Pick<CupKey, 'sportLeagueId' | 'championshipYear'>>): Promise<CupSeason[]>;
  /**
   * The open all-slots cups, of every league, on the Season (#2644): the ones its stated schedule can crown.
   * Don't use for: the cups one slot counts toward (`findOpenCupsCoveringSlot`).
   */
  findOpenAllSlotsCupsOfSeason(sportLeagueSeasonId: string): Promise<Cup[]>;
  /** How many open all-slots cups, of every league, are on the Season (#2644): one count. */
  countOpenAllSlotsCupsOfSeason(sportLeagueSeasonId: string): Promise<number>;
  /**
   * The open cups, of every league, on the Season slot's Season whose definition covers its slot definition.
   * Don't use for: the cups a Season's whole schedule can crown (`findOpenAllSlotsCupsOfSeason`).
   */
  findOpenCupsCoveringSlot(seasonSlotId: string): Promise<Cup[]>;
  /**
   * One contest as a cup reads it, with its league and Season; null when it is gone.
   * Don't use for: the league's cup contests (`findContestsOfSeasons`).
   */
  findLeagueContest(contestId: string): Promise<LeagueCupContest | null>;
  /**
   * One cup's own row, open or crowned, for an open cup's page and its crowning job.
   * Don't use for: the league's open cups (`findOpenByLeagueYear`), what a crowned cup's pages show
   * (`CrownedCupReader`), or the contests a cup counts (`findContestsOfSeasons`).
   */
  findById(id: string): Promise<Cup | null>;
  /**
   * The league's cups of one season, open and crowned, oldest first: which of them a contest counts
   * in (`CupService.cupsCountingContest`).
   * Don't use for: a page of a season's cups (`findOpenByLeagueYear` and `CrownedCupReader`), or one
   * cup (`findById`).
   */
  findByLeagueSeason(leagueId: string, championshipYear: number): Promise<Cup[]>;
  /**
   * The league's open cups of one season, oldest first: the ones whose standings are worked out on read.
   * Don't use for: its crowned cups (`CrownedCupReader.findCupsOfYear`), or every season
   * (`findOpenByLeague`).
   */
  findOpenByLeagueYear(leagueId: string, championshipYear: number): Promise<Cup[]>;
  /**
   * The league's open cups of every season, oldest first: the open part of the All years summary and
   * of a squad's whole history.
   * Don't use for: one season (`findOpenByLeagueYear`), or its crowned cups (`CrownedCupReader`).
   */
  findOpenByLeague(leagueId: string): Promise<Cup[]>;
  /**
   * The seasons in which the league has an open cup and a contest that cup's Season lists (drafts
   * left out), newest first: what the year picker offers beside the crowned cups' years.
   * Don't use for: the seasons with a crowned cup (`CrownedCupReader.findYears`).
   */
  findOpenCupYears(leagueId: string): Promise<number[]>;
  /**
   * The league's contests of the Seasons named, drafts left out, by first event start: every one,
   * which the service narrows to those a cup's definition counts. One read however many Seasons.
   * Don't use for: places without the contests' list (`findCountableContestsOfSeasons`), one
   * contest (`findLeagueContest`), or a crowned cup's contests (`CrownedCupReader`).
   */
  findContestsOfSeasons(leagueId: string, seasons: ReadonlyArray<Pick<CupKey, 'championshipYear' | 'sportLeagueId'>>): Promise<LeagueCupContest[]>;
  /**
   * What decides whether each of the league's contests of the Seasons named counts in a cup and when
   * it went final, in no order: the same contests `findContestsOfSeasons` lists, so a page of many
   * cups' places agrees with the Cups page. One read however many Seasons.
   * Don't use for: the Cups page or a crowning, which name and date each contest (`findContestsOfSeasons`).
   */
  findCountableContestsOfSeasons(leagueId: string, seasons: ReadonlyArray<Pick<CupKey, 'championshipYear' | 'sportLeagueId'>>): Promise<Array<Pick<LeagueCupContest, 'championshipYear' | 'sportLeagueId'> & { contest: CountableCupContest }>>;
  /** Each squad's settled finish in the contests, from its best entry. */
  findFinishes(contestIds: readonly string[]): Promise<CupContestFinish[]>;
  /**
   * Crowns an OPEN cup: freezes its standings, the points profile they were scored on, and its
   * own record of the contests it counted with each squad's points in each (#3971), and copies
   * onto the cup the parts of its name as its Season, sports league and definition read inside
   * the transaction, all in one transaction, written once. Cases:
   * - crowned: the cup, crowned
   * - notCrowned: it was already crowned, or it is gone, so two crownings never both write
   * - standingsOutOfDate: a team the standings name is gone (#3592); nothing written
   */
  crown(cupId: string, crowning: CupCrowningRecord): Promise<CupCrownResult>;
}

/** One squad's finish and points in a contest a crowned cup counted, as the crowning writes it (#3971). */
export interface CrownedCupContestFinishRecord {
  squadId: string;
  place: number;
  /** Entries sharing the place, the squad's own included. */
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
  standings: readonly CupStanding[];
  contests: readonly CrownedCupContestRecord[];
}
