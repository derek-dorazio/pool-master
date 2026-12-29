import type { BackgroundJobRequest, ChampionshipCalendarInput, CurrentChampionshipYearInput, ChampionshipYearSeasonSlots, ChampionshipYearStatus, ChampionshipProfile, ClosedYearFinishOutcome, ContestResultCount, ContestSquadFinish, ContestStatus, ContestType, EventNameFields, PlatformPointsProfile, PointsProfile, PointsProfilePlace, SettledContestSquadFinish, SquadStatus, TemplateCoverageMode } from '../domain';
import type { FinishedContest, HistoryContest, SquadTrophyRun, TrophyRun } from './history-contest';
import type { ProfileDeletion } from './sport-catalog-ports';

/** A contest of an open year that went final, as a contest list names it (#837). */
export interface FinalContest {
  id: string;
  name: string;
  contestType: ContestType;
  /** The sports league its events are in, such as "PGA Tour". */
  sportLeagueName: string;
  /** When it went final; null for a contest completed before the time was kept. */
  completedAt: Date | null;
  /** The championship year it counts in (#2021), whenever it went final. */
  championshipYear: number;
}

/** A slot definition a contest covers, as its perpetual trophy is keyed and named by (#2024). */
export interface TrophySlotDefinition {
  id: string;
  /** The league's proper name for the slot, such as "Masters"; null when it has none. */
  name: string | null;
  /** `SportLeagueCompetitionSlot.awardsTrophy`: whether winning the slot wins a trophy. */
  awardsTrophy: boolean;
}

/** Each squad's finish in a settled contest (#863, #2022), written at settlement and read by league and year. */
export interface ChampionshipRepository {
  /**
   * Writes a contest's finishes, replacing any it has, all or none: at its first settlement, at a
   * retry of one that failed before the contest completed (the retry's places stand), and at a
   * Re-settle (18.B), its squads placed again, one no longer placed gone. Answers how many it wrote.
   */
  replaceContestFinishes(contestId: string, finishes: readonly ContestSquadFinish[]): Promise<number>;
  /**
   * The league's finishes of every championship year but the closed ones named, in the order their
   * contests settled: what the open years on a history page are worked out from, the championship's
   * places, the open cups' and a squad's medals alike. The closed part is `ClosedYearReader`'s. The caller names the years it read there, so a year closing between the two reads is
   * in one part, never both or neither.
   * Don't use for: one year (`findByLeagueYear`).
   */
  findOfOpenYears(leagueId: string, closedYears: readonly number[]): Promise<SettledContestSquadFinish[]>;
  /**
   * The league's finishes of one open championship year, in the order their contests settled: the
   * year's standings, ranked on read.
   * Don't use for: a closed year (`ClosedYearReader.findChampionship`), a list of years
   * (`findOfOpenYears`), or who won the contests on a list (`findWinnersAndSquadFinishes`).
   */
  findByLeagueYear(leagueId: string, championshipYear: number): Promise<SettledContestSquadFinish[]>;
  /**
   * The 1st places in each contest named, several on a tie, and the squad's own finish when one is
   * named, in no order: who won each contest of an open year's list, and the squad's place in it. A
   * contest anybody placed in has a 1st place, so one with none here has no result.
   * Cases:
   * - winners-alone: no squad named, the 1st places and no other finish
   * - with-a-squad: the squad's own finish too, once when it won
   * Don't use for: a year's standings (`findByLeagueYear`), or a closed year's contests
   * (`ClosedYearReader.findContests`), whose winners their close saved.
   */
  findWinnersAndSquadFinishes(contestIds: readonly string[], squadId: string | null): Promise<SettledContestSquadFinish[]>;
  /**
   * The league's contests that count in a sports league cup (#2035: a championship on Cup contests
   * counts only these), of the championship years named. The one answer to "Cup contests": a
   * contest one of the league's cups on its Season counts (`contestCountsInCup`, #2036). For
   * scoring open years and for a year's close, which saves the answer
   * (`LeagueChampionshipYearContest.countedInCup`).
   */
  findCupContestIds(leagueId: string, championshipYears: readonly number[]): Promise<Set<string>>;
  /** The league's open and live contests, which count once final, by their championship year (#2021). */
  countUnfinishedContestsByYear(leagueId: string): Promise<ReadonlyMap<number, number>>;
  /**
   * The league's completed contests of one open championship year, however late they went final
   * (#837, #2021): the Championship page's contest list, and what each championship
   * profile would count.
   * Don't use for: a closed year (`ClosedYearReader.findContests`), a list that shows no winners
   * (`findFinishedContestsOfYear`), one squad's contests
   * (`findFinalContestsPlacedIn`, `findFinalContestsEntered`), or League Home's recent finals
   * (`findFinalContestsSince`).
   */
  findFinalContestsOfYear(leagueId: string, championshipYear: number): Promise<FinalContest[]>;
  /**
   * The league's completed contests of one open championship year, each named with its entry counts
   * and not who won it, in no order: Manage contests' History (#4066).
   * Don't use for: a closed year (`ClosedYearReader.findFinishedContests`), or a list that shows
   * winners or what counted (`findFinalContestsOfYear`).
   */
  findFinishedContestsOfYear(leagueId: string, championshipYear: number): Promise<FinishedContest[]>;
  /**
   * The completed contests of one open championship year the squad placed in, with `place` only
   * those it finished in that place: a row, or one cell, of the finish matrix, before the league's
   * championship profile says which count.
   * Cases:
   * - every-place: every contest the squad placed in
   * - one-place: only those it finished in the place named
   * Don't use for: a closed year (`ClosedYearReader.findSquadCountedContests`), or the contests it
   * entered without placing (`findFinalContestsEntered`).
   */
  findFinalContestsPlacedIn(leagueId: string, championshipYear: number, squadId: string, place: number | null): Promise<FinalContest[]>;
  /**
   * The completed contests of one open championship year the squad has an entry in, placed or not
   * (#2022): a team's Past contests.
   * Don't use for: a closed year (`ClosedYearReader.findSquadEnteredContests`), only the newest few
   * (`findLatestFinalContestsEntered`), or the ones it placed in (`findFinalContestsPlacedIn`).
   */
  findFinalContestsEntered(leagueId: string, championshipYear: number, squadId: string): Promise<FinalContest[]>;
  /**
   * The newest `limit` of the completed contests of one open championship year the squad has an
   * entry in, placed or not, the one settled last first and level ones by name: the few of a team's
   * past contests My team shows before All.
   * Don't use for: a closed year (`ClosedYearReader.findSquadLatestContests`), or the year's whole
   * list (`findFinalContestsEntered`).
   */
  findLatestFinalContestsEntered(leagueId: string, championshipYear: number, squadId: string, limit: number): Promise<FinalContest[]>;
  /**
   * The league's completed contests that went final at or after the moment, of every championship
   * year but the closed ones named (#3135): League Home's recent finals, whose closed part is
   * `ClosedYearReader.findContestsFinalSince`.
   * Due: a since-window: League Home's recent finals, the contests that went final in the last few days.
   * Don't use for: one year's contests (`findFinalContestsOfYear`).
   */
  findFinalContestsSince(leagueId: string, since: Date, closedYears: readonly number[]): Promise<FinalContest[]>;
  /**
   * The championship years a contest of the league went final in, newest first, but the closed ones
   * named: the open part of the years a list of finished contests offers.
   * Don't use for: the closed ones (`ClosedYearReader.findYearsWithContests`).
   */
  findOpenFinalYears(leagueId: string, closedYears: readonly number[]): Promise<number[]>;
  /**
   * How many entries each contest named has (#2022), keyed by contest id; a contest with none is
   * left out: the field of an open year's squares contest, which writes no finishes.
   * Don't use for: a closed year's contests, whose close saved the count (`ClosedYearReader.findContests`).
   */
  countContestEntries(contestIds: readonly string[]): Promise<ReadonlyMap<string, number>>;
  /**
   * The league's completed contests of every championship year but the closed ones named, each with
   * its perpetual trophy and its squads' finishes, squares aside, in the order they settled: the
   * open part of what the record book, alone, is worked out from. The closed part is
   * `ClosedYearReader.findHistoryContests`.
   * Don't use for: who won each trophy (`findOpenTrophyRuns`), one squad's plates and recurring contests
   * (`findOpenSquadTrophyRuns`), a contest list (`findFinalContestsOfYear`), or a year's standings
   * (`findByLeagueYear`).
   */
  findOpenHistoryContests(leagueId: string, closedYears: readonly number[]): Promise<HistoryContest[]>;
  /**
   * The league's completed contests of every championship year but the closed ones named that are a
   * run of a perpetual trophy, each with who won it, in the order they settled: the open part of
   * the trophies page. The closed part is `ClosedYearReader.findTrophyRuns`.
   * Don't use for: the record book, which reads every squad's finish (`findOpenHistoryContests`),
   * or one squad's plates and places (`findOpenSquadTrophyRuns`).
   */
  findOpenTrophyRuns(leagueId: string, closedYears: readonly number[]): Promise<TrophyRun[]>;
  /**
   * The league's completed contests of every championship year but the closed ones named that are a
   * run of a perpetual trophy, each with who won it, the squad's finish in it and how many entries were
   * ranked, in the order they settled: the open part of a squad's plates and recurring contests. The
   * closed part is `ClosedYearReader.findSquadTrophyRuns`.
   * Don't use for: the trophies page (`findOpenTrophyRuns`), or every squad's finish
   * (`findOpenHistoryContests`).
   */
  findOpenSquadTrophyRuns(leagueId: string, squadId: string, closedYears: readonly number[]): Promise<SquadTrophyRun[]>;
}

/** What still holds a league's championship year open (#2021), as the year close reads it. */
export interface ChampionshipYearState {
  /** The league's contests in the year, drafts that can never open aside. */
  contestCount: number;
  /** Of those, the ones not yet final. */
  unfinishedContestCount: number;
  /**
   * The league's OPEN cups of the year (#2036): the crowning job crowns each once every slot it
   * covers is finished and every contest it counts is final, and the year waits for it.
   */
  uncrownedCupCount: number;
}

/** A league and one of its championship years. */
export interface LeagueChampionshipYearKey {
  leagueId: string;
  championshipYear: number;
}

/** The close of a league's championship years (#2021), what still holds one open, and the calendar. What a closed year holds is `ClosedYearReader`'s. */
export interface LeagueChampionshipYearRepository {
  /**
   * Whether the league's year is closed, one indexed row: for the year close (not twice) and the plan
   * gate on a closed year's pages. Don't use for: which of a league's years are closed, or
   * anything a closed year holds (`ClosedYearReader`).
   */
  isClosed(key: LeagueChampionshipYearKey): Promise<boolean>;
  /**
   * The year's state, drafts that can never open aside.
   *
   * Due: a draft's covered slot lock passes (#3078): the lock is a time no status holds, and the draft stops holding the year open then.
   */
  readYearState(key: LeagueChampionshipYearKey, now: Date): Promise<ChampionshipYearState>;
  /**
   * What the league's championship calendar is read from: its closed years, its counted contests
   * of the other years by year (drafts that can never open aside), of each of its open years'
   * Seasons the slots still to finish that can be its last in play (its last competition's last
   * kind of slot, and of weeks the latest) and the current Season year of every active sport league, not
   * only the league's own: a league with no contests has none of its own.
   * Don't use for: the year the league is in now alone (`readCurrentYearInput`), which needs no slot or contest.
   *
   * Due: a draft's covered slot lock passes (#3078): the lock is a time no status holds, and the draft stops counting then.
   */
  readCalendarInput(leagueId: string, now: Date): Promise<ChampionshipCalendarInput>;
  /**
   * What the year the league is in now is worked out from (`currentChampionshipYear`), year numbers
   * only: its closed years, the other years it has a counted contest in and a live one in (drafts
   * that can never open aside), and every active sport league's current Season year. For the pages
   * that name the current year and show no calendar.
   * Don't use for: the calendar's years or what holds one open (`readCalendarInput`).
   *
   * Due: a draft's covered slot lock passes, as in `readCalendarInput`.
   */
  readCurrentYearInput(leagueId: string, now: Date): Promise<CurrentChampionshipYearInput>;
  /**
   * The year's final contests, each with everything the close copies of it into the closed year's
   * record (#3971): its names, its Season, what keys its trophy, its entries' squads and its
   * squads' finishes, in the order they settled. Called once, by the year close
   * (`ChampionshipYearCloseService.closeYear`), in the close's unit of work.
   * Don't use for: a page or a list. An open year's pages read `ChampionshipRepository`; a closed
   * year's read the rows the close wrote.
   */
  readCloseContests(key: LeagueChampionshipYearKey): Promise<YearCloseContest[]>;
  /**
   * The league's squads the year close ranks (#3971): each one's id, its name (equal squads are
   * listed by name) and its status (an inactive squad is ranked only when it placed). Called
   * once, by the year close (`ChampionshipYearCloseService.closeYear`).
   * Don't use for: a page, a squad list or an open year's standings. Those read the squads module.
   */
  readCloseSquads(leagueId: string): Promise<YearCloseSquad[]>;
  /**
   * Closes the year and writes its whole record in one transaction: the year row with the
   * profiles the record was scored on (#2035) and the championship's name as the league row
   * reads inside the transaction, its standings, its contests with their trophy
   * slots and finishes (#3971), and the close's follow-up jobs. Written once and never again:
   * `alreadyClosed` writes nothing, which a close never undoes. `profilesChanged` also writes
   * nothing: the league's profiles are no longer the ones the record was scored on (a settings
   * save slipped between the scoring and the write), so the next check closes it on the new ones.
   */
  close(key: LeagueChampionshipYearKey, closedAt: Date, record: LeagueChampionshipYearRecord, jobs: readonly BackgroundJobRequest[]): Promise<LeagueChampionshipYearCloseResult>;
  /**
   * How many saved history rows name the squad (#4017): its standings in closed championship years,
   * its finishes in their contests (entered and not placed included), and its standings in crowned
   * cups. A squad with any is kept, so the delete of an inactive squad
   * (`SquadService.deleteInactiveSquad`) asks it before deleting anything; three counts.
   * Don't use for: places in contests of an open year
   * (`ContestEntryStandingRepository.countFinishedPlacesOfSquad`), or a squad's history page.
   */
  countSavedHistoryOfSquad(squadId: string): Promise<number>;
}

/** `LeagueChampionshipYearRepository.close`'s answer. */
export type LeagueChampionshipYearCloseResult = 'closed' | 'alreadyClosed' | 'profilesChanged';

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

/** A squad of the league as the year close ranks it (`readCloseSquads`, #3971). */
export interface YearCloseSquad {
  id: string;
  name: string;
  status: SquadStatus;
}

/** One squad that entered a closed year's contest, as the close writes it (#3971). */
export type ClosedYearContestFinishRecord =
  | {
    squadId: string;
    outcome: typeof ClosedYearFinishOutcome.PLACED;
    place: number;
    /** Entries sharing the place, the squad's own included. */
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
  standings: LeagueChampionshipYearStandingRecord[];
  contests: ClosedYearContestRecord[];
}

/** A contest a championship year counts that is not final yet. */
export interface ChampionshipYearUnfinishedContest {
  id: string;
  /** The championship year it counts in. */
  championshipYear: number;
  name: string;
  status: ContestStatus;
  leagueId: string;
  leagueName: string;
  sportLeagueId: string;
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

/** The global championship years (#2666): what the hourly year check reads and moves, and whether a year still takes changes. */
export interface ChampionshipYearRepository {
  /**
   * Whether the championship year of a Season, a Season slot or an event takes no change any more
   * (`isChampionshipYearFrozen`, #4017): asked before each write to one of them, in the unit of work
   * that would write, by a root admin's write (`requireYearOpen`), a feed's write step and a
   * Re-settle. Every feed write unit asks this before its first write, after the lock it takes first
   * where it takes one, and writes nothing when it is true. False for a place that does not exist: its own write answers that it is gone.
   * Don't use for: a list of rows (`findFrozenPlaces`), or whether one league has closed its year
   * (`LeagueChampionshipYearRepository.isClosed`).
   */
  isFrozen(place: ChampionshipYearPlace): Promise<boolean>;
  /**
   * Which of these events, Season slots and Seasons are in a championship year that takes no change
   * any more, in one read of each kind asked, however many: what a page of root admin overrides, or
   * of findings, is offered by (`AdminOverrideOffers`, #4017).
   * Don't use for: one row's answer (`isFrozen`).
   */
  findFrozenPlaces(places: ChampionshipYearPlaces): Promise<FrozenChampionshipYearPlaces>;
  /**
   * The years not SETTLED yet, OPEN or CLOSING, oldest first: the ones the hourly check
   * (`ChampionshipYearSettleScheduler`) looks at. A CLOSING year is still checked until every league
   * has closed it.
   */
  findUnsettledYears(): Promise<number[]>;
  /** Every year, newest first: what the root admin's Championship years page lists. */
  findAll(): Promise<ChampionshipYearRow[]>;
  /**
   * Each Season of each year, with its real slots grouped, for `championshipYearSettlesAt`: one
   * read however many years are asked, keyed by year. A year with no Season has no entry.
   */
  readSettleSeasons(years: readonly number[]): Promise<Map<number, Array<ChampionshipYearSeasonSlots & { sportLeagueId: string }>>>;
  /**
   * The years' counted contests (drafts that can never open aside) not yet final, in every league:
   * one read however many years are asked, oldest contest first.
   */
  findUnfinishedContests(years: readonly number[], now: Date): Promise<ChampionshipYearUnfinishedContest[]>;
  /** The leagues with a final contest in the year whose year has not closed yet; asked once none is unfinished. */
  findLeaguesToClose(year: number): Promise<string[]>;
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
