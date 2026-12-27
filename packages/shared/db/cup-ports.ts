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
 * One of the league's contests in a cup's Season, as the cup reads it: with what the counting
 * rule (`contestCountsInCup`) reads, since a Season's cups each count only some of its contests.
 */
export interface CupContest extends CupCountingContest {
  id: string;
  name: string;
  status: ContestStatus;
  contestType: ContestType;
  /** When its first event starts. */
  firstEventStartsAt: Date;
  /** When it went COMPLETED; null before. */
  completedAt: Date | null;
}

/** One of the league's contests, with the Season whose cups can count it. */
export interface LeagueCupContest {
  leagueId: string;
  championshipYear: number;
  sportLeagueId: string;
  contest: CupContest;
}

/**
 * One squad's finish in a settled contest as the cup scores it: the championship's row for it
 * (#863), written once at settlement, so the cup and the championship read the same finish.
 */
export interface CupContestFinish extends SquadContestFinish {
  contestId: string;
  /** When settlement wrote it: a crowned cup counts only finishes written before its crowning. */
  recordedAt: Date;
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

/** The cups a league has, and what their standings are worked out from (#841). */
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
   * Don't use for: the league's cup contests (`findLeagueContests`).
   */
  findLeagueContest(contestId: string): Promise<LeagueCupContest | null>;
  /**
   * One cup's own row, for its page, its crowning job and the plan gate's year.
   * Don't use for: the league's cups of a season (`findByLeagueSeason`), or the contests a cup
   * counts (`findContests`).
   */
  findById(id: string): Promise<Cup | null>;
  /**
   * The league's cups of one season, oldest first.
   * Don't use for: every season (`findByLeague`), or one cup (`findById`).
   */
  findByLeagueSeason(leagueId: string, championshipYear: number): Promise<Cup[]>;
  /**
   * Every cup of the league, of every season, oldest first.
   * Don't use for: one season (`findByLeagueSeason`).
   */
  findByLeague(leagueId: string): Promise<Cup[]>;
  /** The seasons in which the league has a contest a cup lists (drafts left out), newest first. */
  findChampionshipYears(leagueId: string): Promise<number[]>;
  /**
   * The league's contests of the cup's Season, drafts left out, by first event start: every one,
   * which the service narrows to those the cup's definition counts.
   * Don't use for: every cup's contests in one read (`findLeagueContests`), or one contest
   * (`findLeagueContest`).
   */
  findContests(key: Pick<CupKey, 'leagueId' | 'championshipYear' | 'sportLeagueId'>): Promise<CupContest[]>;
  /**
   * The league's contests of every cup, or of one season's, drafts left out, by first event
   * start: what `findContests` reads for each cup, in one read.
   * Cases:
   * - every-year: the contests of every season's cups
   * - one-year: one championship year's alone
   *
   * Don't use for: one cup's Season (`findContests`), or one contest (`findLeagueContest`).
   */
  findLeagueContests(leagueId: string, championshipYear?: number): Promise<LeagueCupContest[]>;
  /** Each squad's settled finish in the contests, from its best entry. */
  findFinishes(contestIds: readonly string[]): Promise<CupContestFinish[]>;
  /** The crowned cups' frozen standings, by cup and position; none for an open one. */
  findStandings(cupIds: readonly string[]): Promise<CupStanding[]>;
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
