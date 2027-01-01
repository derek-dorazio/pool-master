import type { BackgroundJobRequest, ChampionshipYearStatus, ChampionshipProfile, ClosedYearFinishOutcome, ContestResultCount, ContestSquadFinish, ContestType, EventNameFields, PlatformPointsProfile, PointsProfile, PointsProfilePlace, TemplateCoverageMode, ContestTypeDefinition } from '../domain';
import type { TrophySlotDefinition } from './championship-season-ports';
import type { ProfileDeletion } from './sport-catalog-ports';

/**
 * Each squad's finish in a settled contest (#863, #2022), written at settlement: the championship's,
 * the history's and the cups' one record of who placed where. A finish names its contest and squad
 * by id; when it settled is its contest's (`FinalContestReader.findSettledTimes`).
 */
export interface ContestFinishRepository {
  /**
   * Writes a contest's finishes, replacing any it has, all or none: at its first settlement, at a
   * retry of one that failed before the contest completed (the retry's places stand), and at a
   * Re-settle (18.B), its squads placed again, one no longer placed gone. Answers how many it wrote.
   */
  replaceContestFinishes(contestId: string, finishes: readonly ContestSquadFinish[]): Promise<number>;
  /**
   * The league's finishes of every championship year but the closed ones named, in no order: what
   * the open years on a history page are worked out from, the championship's places, the open cups'
   * and a squad's medals alike. The closed part is `ClosedYearReader`'s. The caller names the years
   * it read there, so a year closing between the two reads is in one part, never both or neither.
   * Returns: each finish's own columns.
   * Don't use for: one year (`findByLeagueYear`).
   */
  findOfOpenYears(leagueId: string, closedYears: readonly number[]): Promise<ContestSquadFinish[]>;
  /**
   * The league's finishes of one open championship year, in no order: the year's standings, ranked
   * on read.
   * Returns: each finish's own columns.
   * Don't use for: a closed year (`ClosedYearReader.findChampionship`), a list of years
   * (`findOfOpenYears`), or who won the contests on a list (`findWinnersAndSquadFinishes`).
   */
  findByLeagueYear(leagueId: string, championshipYear: number): Promise<ContestSquadFinish[]>;
  /**
   * The 1st places in each contest named, several on a tie, and the squad's own finish when one is
   * named, by squad id: who won each contest of an open year's list or trophy, and the squad's place
   * in it. A contest anybody placed in has a 1st place, so one with none here has no result.
   * Returns: each finish's own columns.
   * Cases:
   * - winners-alone: no squad named, the 1st places and no other finish
   * - with-a-squad: the squad's own finish too, once when it won
   * Don't use for: a year's standings (`findByLeagueYear`), every place of a contest
   * (`findOfContests`), or a closed year's contests (`ClosedYearReader.findContests`), whose winners
   * their close saved.
   */
  findWinnersAndSquadFinishes(contestIds: readonly string[], squadId: string | null): Promise<ContestSquadFinish[]>;
  /**
   * Every finish of the contests named, best place first and then by squad id: what an open cup
   * scores, what the record book reads, and what a year's close copies. No ids read nothing.
   * Returns: each finish's own columns.
   * Don't use for: who won them (`findWinnersAndSquadFinishes`), how many they ranked
   * (`findRankedEntryCounts`), or a year's standings (`findByLeagueYear`).
   */
  findOfContests(contestIds: readonly string[]): Promise<ContestSquadFinish[]>;
  /**
   * How many entries each contest named ranked, by contest id; one nobody placed in is left out:
   * Manage contests' History, which names no winner. No ids read nothing.
   * Returns: one count a contest.
   * Don't use for: how many entered (`FinalContestReader.countEntries`).
   */
  findRankedEntryCounts(contestIds: readonly string[]): Promise<ReadonlyMap<string, number>>;
}

/** A league and one of its championship years. */
export interface LeagueChampionshipYearKey {
  leagueId: string;
  championshipYear: number;
}

/** The close of a league's championship years (#2021): whether one is closed, and its one write. What a closed year holds is `ClosedYearReader`'s. */
export interface LeagueChampionshipYearRepository {
  /**
   * Whether the league's year is closed, one indexed row: for the year close (not twice) and the plan
   * gate on a closed year's pages. Don't use for: which of a league's years are closed, or
   * anything a closed year holds (`ClosedYearReader`).
   */
  isClosed(key: LeagueChampionshipYearKey): Promise<boolean>;
  /**
   * Closes the year and writes its whole record in one transaction: the year row with the
   * profiles the record was scored on (#2035) and the championship's name, its standings, its
   * contests with their trophy slots and finishes (#3971), and the close's follow-up jobs. The
   * caller holds the league's row (`LeagueRepository.lockForYearClose`) from before it read the
   * league, so the profiles and the name are still the league's. Written once and never again:
   * `false`, writing nothing, for a year closed already, which a close never undoes.
   */
  close(key: LeagueChampionshipYearKey, closedAt: Date, record: LeagueChampionshipYearRecord, jobs: readonly BackgroundJobRequest[]): Promise<boolean>;
  /**
   * How many saved history rows of closed championship years name the squad (#4017): its standings,
   * and its finishes in their contests (entered and not placed included). A squad with any is kept,
   * so the delete of an inactive squad (`SquadService.deleteInactiveSquad`) asks it, and the cups'
   * own count (`CupRepository.countSavedStandingsOfSquad`), before deleting anything; two counts.
   * Don't use for: places in contests of an open year
   * (`ContestEntryStandingRepository.countFinishedPlacesOfSquad`), or a squad's history page.
   */
  countSavedHistoryOfSquad(squadId: string): Promise<number>;
  /**
   * Deletes every closed year of a league under delete, with everything its close saved, before the
   * league's squads: a saved standing or finish keeps its squad (#4017). The caller holds the league
   * (`LeagueRepository.holdForDelete`).
   */
  deleteAllOfLeague(leagueId: string): Promise<void>;
}

/** One squad's final place in a closed year with its tallies, as the close writes it (#2666, #3971). */
export interface LeagueChampionshipYearStandingRecord {
  squadId: string;
  position: number;
  /** "T2" for a shared 2nd. */
  displayPosition: string;
  /** Tenths of a point. */
  points: number;
  /** Its counted finishes in 1st to 10th, ten counts, the first its 1sts. */
  placeCounts: number[];
  /** Counted contests it placed in. */
  played: number;
}

/**
 * A final contest of a league's championship year as the close reads it (#3971): the in-season
 * rows the close copies from, read once so the closed year never reads them again.
 */
export interface YearCloseContest {
  id: string;
  name: string;
  contestType: ContestType;
  /** What its contest type is. */
  typeDefinition: ContestTypeDefinition;
  /** The setup it was made from; null for a contest made from none, which earns no trophy. */
  template: { id: string; name: string; coverageMode: TemplateCoverageMode } | null;
  /** The definitions of the Season slots it covers, each once, in play order. */
  slotDefinitions: TrophySlotDefinition[];
  /** The name of the event on its covered slots when there is exactly one; else null. */
  event: EventNameFields | null;
  sportLeagueId: string;
  sportLeagueName: string;
  season: { id: string; name: string };
  /** The Season before its own in its sport league's order (`previousSeasonIds`); null for the first. */
  previousSeasonId: string | null;
  /** `Contest.endsAt`; null for a contest completed before the time was kept. */
  endedAt: Date | null;
  /** `Contest.settledAt`: when it completed. */
  settledAt: Date;
  /** How many entries it has, placed or not. */
  entryCount: number;
  /** The squads with an entry in it, each once. */
  enteredSquadIds: string[];
  /** Its squads' finishes as settlement wrote them; none for a squares contest or when nobody placed. */
  finishes: Array<Pick<ContestSquadFinish, 'squadId' | 'place' | 'tiedCount' | 'rankedEntryCount'>>;
}

/** One squad that entered a closed year's contest, as the close writes it (#3971). */
export type ClosedYearContestFinishRecord =
  | {
    squadId: string;
    outcome: typeof ClosedYearFinishOutcome.PLACED;
    place: number;
    /** Squads tied at the place, this one included; a squad's own entries never count twice (#4624). */
    tiedCount: number;
    /** Tenths of a point under the year's frozen points profile, whether or not the contest counted. */
    points: number;
  }
  | { squadId: string; outcome: typeof ClosedYearFinishOutcome.ENTERED_NOT_PLACED };

/** One final contest of a closed year, as the close writes it (#3971): `LeagueChampionshipYearContest` and its children. */
export interface ClosedYearContestRecord {
  contestId: string;
  contestName: string;
  contestType: ContestType;
  setupName: string | null;
  /** The recurring-contest key (`trophyKeyOf`): its template, or null for no trophy. */
  trophyTemplateId: string | null;
  /** The key's slot definitions; empty for a key of the template alone, and for no trophy. */
  trophySlotDefinitionIds: string[];
  sportLeagueId: string;
  sportLeagueName: string;
  sportLeagueSeasonId: string;
  seasonName: string;
  previousSeasonId: string | null;
  /** The one event's stored name; null with `eventWeekNumber` set for a week event, and both null for no single event. */
  eventName: string | null;
  eventWeekNumber: number | null;
  /** The proper name of the one slot definition it covered; null for several or none. */
  soleSlotName: string | null;
  endedAt: Date | null;
  settledAt: Date;
  entryCount: number;
  rankedEntryCount: number;
  championshipCount: ContestResultCount;
  countedInCup: boolean;
  finishes: ClosedYearContestFinishRecord[];
}

/** Everything a year's close writes (#3971), scored on the two profiles it names. */
export interface LeagueChampionshipYearRecord {
  /** The league's points profile the standings and finishes were scored on, which the close freezes. */
  platformPointsProfileId: string;
  /** The league's championship profile that decided which contests count, which the close freezes. */
  platformChampionshipProfileId: string;
  /** What the league calls its championship, which the close copies (#3971). */
  cupName: string;
  standings: LeagueChampionshipYearStandingRecord[];
  contests: ClosedYearContestRecord[];
}

/** One global championship year (#2666) as its row stands: OPEN, CLOSING, or SETTLED with when. */
export interface ChampionshipYearRow {
  year: number;
  status: ChampionshipYearStatus;
  settledAt: Date | null;
}

/**
 * What belongs to one championship year (#4017), named by its own id: a Season by its column, a
 * Season slot and an event by their Season.
 */
export type ChampionshipYearPlace = { sportLeagueSeasonId: string } | { seasonSlotId: string } | { sportEventId: string };

/** Events, Season slots and Seasons, by id, whose championship years are asked about together. */
export interface ChampionshipYearPlaces {
  sportEventIds: readonly string[];
  seasonSlotIds: readonly string[];
  sportLeagueSeasonIds: readonly string[];
}

/** Those of the places asked about whose championship year takes no change any more, by id. */
export interface FrozenChampionshipYearPlaces {
  sportEventIds: ReadonlySet<string>;
  seasonSlotIds: ReadonlySet<string>;
  sportLeagueSeasonIds: ReadonlySet<string>;
}

/** The global championship years (#2666): their status, which the hourly year check moves, and whether a year still takes changes. */
export interface ChampionshipYearRepository {
  /**
   * Creates the championship year's row, OPEN, unless it has one (#2666, #3160): a Season that names
   * the year needs it. In the caller's unit of work.
   * Called by: the sport catalog owner's write of a league's next Season.
   * Don't use for: whether a year takes changes (`isFrozen`).
   */
  ensure(year: number): Promise<void>;
  /**
   * Whether the championship year of a Season, a Season slot or an event takes no change any more
   * (`FROZEN_CHAMPIONSHIP_YEAR_STATUSES`, #4017): asked before each write to one of them, in the unit of work
   * that would write, by a root admin's write (`requireYearOpen`), a feed's write step and a
   * Re-settle. Every feed write unit asks this before its first write, after the lock it takes first
   * where it takes one, and writes nothing when it is true. False for a place that does not exist: its own write answers that it is gone.
   * Cases:
   * - of-an-event: the year of the event's Season
   * - of-a-season-slot: the year of the slot's Season
   * - of-a-season: the Season's own year
   * Don't use for: a list of rows (`FrozenPlaces`), or whether one league has closed its year
   * (`LeagueChampionshipYearRepository.isClosed`).
   */
  isFrozen(place: ChampionshipYearPlace): Promise<boolean>;
  /**
   * The years not SETTLED yet, OPEN or CLOSING, oldest first: the ones the hourly check
   * (`ChampionshipYearSettleScheduler`) looks at. A CLOSING year is still checked until every league
   * has closed it.
   */
  findUnsettledYears(): Promise<number[]>;
  /** Every year, newest first: what the root admin's Championship years page lists. */
  findAll(): Promise<ChampionshipYearRow[]>;
  /**
   * Moves an OPEN year to CLOSING (#4017), in the unit of work that queues its leagues' year ends;
   * false when it was CLOSING or SETTLED already. Called by the year check alone.
   */
  startClosing(year: number): Promise<boolean>;
  /** Moves a CLOSING year to SETTLED once every league has closed it; false when it was settled already. */
  settle(year: number, settledAt: Date): Promise<boolean>;
}

/**
 * Points profiles (#2035): platform ones seeded by migration and each league's own custom points.
 * Select-only (#2364): a profile is made or deleted, never changed.
 */
export interface PointsProfileRepository {
  /**
   * What a league can pick: every platform profile, then the league's own one it names, if any.
   * Don't use for: scoring a year or cup from the profiles it names (`findByIds`).
   */
  findForLeague(leagueId: string): Promise<PointsProfile[]>;
  /**
   * Whether the league can pick this one profile: a platform profile, or the league's own one it
   * names. The check a cup settings save makes on the profile it was sent. False for an unknown id.
   * Don't use for: the list a league picks from (`findForLeague`).
   */
  isPickableByLeague(leagueId: string, platformPointsProfileId: string): Promise<boolean>;
  /** Every platform profile, by code, with its places: what the root admin's Profiles page lists (#2483). */
  findPlatform(): Promise<PlatformPointsProfile[]>;
  /**
   * The named points profiles with their places, for scoring the years and cups that name them (the
   * championship and cup scoring). Don't use for: what a league may pick (`findForLeague`) or the root
   * admin's list (`findPlatform`).
   */
  findByIds(ids: readonly string[]): Promise<PointsProfile[]>;
  /**
   * The league's own profile with exactly these places, made when it has none.
   * Don't use for: reading what a league may pick, since it writes when none matches
   * (`findForLeague`).
   */
  findOrCreateForLeague(leagueId: string, places: readonly PointsProfilePlace[]): Promise<PointsProfile>;
  /**
   * Deletes a league's own profile nothing names any more: `IN_USE` when a league, a crowned cup or
   * a closed year still names it, and `NOT_FOUND` when no league owns that id (a platform profile, or gone).
   */
  deleteUnlessUsed(id: string): Promise<ProfileDeletion>;
}

/** Championship profiles (#2035): seeded by migration, select-only. */
export interface ChampionshipProfileRepository {
  /**
   * Every championship profile: the root admin's Profiles list and the league settings' choices.
   * Don't use for: the profiles a league or its closed years name (`findByIds`).
   */
  findAll(): Promise<ChampionshipProfile[]>;
  /**
   * The named championship profiles, for scoring the years that name them and checking a league's
   * pick exists. Don't use for: listing the choices (`findAll`).
   */
  findByIds(ids: readonly string[]): Promise<ChampionshipProfile[]>;
}
