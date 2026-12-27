import type { BackgroundJobRequest, ChampionshipCalendarInput, ChampionshipYearSeasonSlots, ChampionshipYearStatus, ChampionshipProfile, ClosedYearFinishOutcome, ContestResultCount, ContestSquadFinish, ContestStatus, ContestType, EventNameFields, PlatformPointsProfile, PointsProfile, PointsProfilePlace, SettledContestSquadFinish, SquadStatus, TemplateCoverageMode } from '../domain';
import type { ProfileDeletion } from './sport-catalog-ports';

/** A contest that went final, as a year's contest list names it (#837). */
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

/** Which final contests to read (#2021): one championship year's, or those named. */
/**
 * Which final contests to read: a championship year's, optionally only those that went final at
 * or after `finishedSince`; those of every year that went final at or after `finishedSince`
 * (League Home's recent finals, #3135); or the listed contests.
 */
export type FinalContestFilter = { championshipYear: number; finishedSince?: Date } | { contestIds: readonly string[] };

/** A slot definition a contest covers, as its perpetual trophy is keyed and named by (#2024). */
export interface TrophySlotDefinition {
  id: string;
  /** The league's proper name for the slot, such as "Masters"; null when it has none. */
  name: string | null;
  /** `SportLeagueCompetitionSlot.awardsTrophy`: whether winning the slot wins a trophy. */
  awardsTrophy: boolean;
}

/**
 * A completed contest made from a template (#874, #2024): what a perpetual trophy is built from. A
 * contest with no template is left out, as it gives no trophy.
 */
export interface TrophyContest {
  id: string;
  templateId: string;
  /** The template's name, such as "Tiered Picks". */
  templateName: string;
  coverageMode: TemplateCoverageMode;
  contestType: ContestType;
  /** The definitions of the Season slots it covers, each once, in play order. */
  slotDefinitions: TrophySlotDefinition[];
  /** The name of the event on its covered slots when there is exactly one, such as "Masters Tournament 2026", a week event's by its parts (#2314); else null. */
  event: EventNameFields | null;
  sportLeagueId: string;
  sportLeagueName: string;
  /** Its Season: the id, the name ("2025-26") and the championship year that orders a sport league's Seasons. */
  season: { id: string; name: string; championshipYear: number };
  /**
   * The Season before its own in its sport league's order: the one with the next lower
   * championship year (set by migration), so a skipped Season is no gap. Null for the first.
   */
  previousSeasonId: string | null;
  /** When it went final; null for a contest completed before the time was kept. */
  completedAt: Date | null;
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
   * Every finish of the league, of every year, in the order their contests settled.
   * Don't use for: one year (`findByLeagueYear`).
   */
  findByLeague(leagueId: string): Promise<SettledContestSquadFinish[]>;
  /**
   * The league's finishes of one championship year; with `settledSince`, only those whose contest settled at or after it (#1782).
   * Cases:
   * - whole-year: every finish of the year
   * - settled-since: only those whose contest settled at or after the moment
   * Due: a since-window: League Home's recent finals, the finishes settled in the last few days.
   * Don't use for: every year of the league (`findByLeague`).
   */
  findByLeagueYear(leagueId: string, championshipYear: number, settledSince?: Date): Promise<SettledContestSquadFinish[]>;
  /** The places of every finish the squad has in the league, counted or not (#2022: its all-time medals). */
  findSquadPlaces(leagueId: string, squadId: string): Promise<number[]>;
  /**
   * The league's contests that count in a sports league cup (#2035: a championship on Cup contests
   * counts only these), of one championship year or, with null, every year. The one answer to
   * "Cup contests": a contest one of the league's cups on its Season counts (`contestCountsInCup`, #2036).
   * Cases:
   * - one-year: the cup contests of the named championship year
   * - every-year: with null, the cup contests of every year
   */
  findCupContestIds(leagueId: string, championshipYear: number | null): Promise<Set<string>>;
  /** The league's open and live contests, which count once final, by their championship year (#2021). */
  countUnfinishedContestsByYear(leagueId: string): Promise<ReadonlyMap<number, number>>;
  /**
   * The league's completed contests of one championship year, or those named (#837, #2021).
   * Cases:
   * - one-year: the year's completed contests however late they went final
   * - finished-since: the year's contests that went final at or after the moment
   * - named-contests: the named contests that are completed
   * Due: a since-window: League Home's recent finals, the contests ended or settled in the last few days.
   * Don't use for: League Home's recent finals across a year's close (`findFinalContestsSince`).
   */
  findFinalContests(leagueId: string, filter: FinalContestFilter): Promise<FinalContest[]>;
  /**
   * The league's completed contests of every championship year that went final at or after the
   * moment (#3135): League Home's recent finals, which can count in two years around a year's close.
   * Don't use for: one year's contests (`findFinalContests`).
   */
  findFinalContestsSince(leagueId: string, since: Date): Promise<FinalContest[]>;
  /** How many entries each contest named has (#2022), keyed by contest id; a contest with none is left out. */
  countContestEntries(contestIds: readonly string[]): Promise<ReadonlyMap<string, number>>;
  /** The contests named that the squad has an entry in, placed or not (#2022: a team's Past contests), each once. */
  findEnteredContestIds(squadId: string, contestIds: readonly string[]): Promise<string[]>;
  /** The league's completed contests made from a template, with what keys and names their perpetual trophies (#874, #2024). */
  findTrophyContests(leagueId: string): Promise<TrophyContest[]>;
}

/** A league's closed championship year (#2021): closed once, never reopened. */
export interface ClosedChampionshipYear {
  championshipYear: number;
  closedAt: Date;
  /** The points profile the year was closed on (#2035), which it keeps scoring with. */
  platformPointsProfileId: string;
  /** Which finishes the year was closed counting (#2035). */
  platformChampionshipProfileId: string;
  /** Each squad's final place, written with the close (#2666): what the closed year reads. */
  standings: LeagueChampionshipYearStandingRow[];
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

/** A league's closed championship years (#2021): read by the year close, history, championship scoring and the Plan page. */
export interface LeagueChampionshipYearRepository {
  /**
   * Every closed year of the league, newest first, each with the profiles it was frozen on and every
   * squad's final place: for championship scoring across all the league's years
   * (`ChampionshipService.scoringOf` with no year).
   * Don't use for: whether one year is closed (`isClosed`), one year's frozen profiles, or the closed
   * year numbers alone. Three callers misuse it today, the Plan page's `listOpenYearSportLeagues` and
   * `HistoryService.getSummary` (year numbers only) and `scoringOf` for one year; #4006 gives them named reads.
   */
  findClosedYears(leagueId: string): Promise<ClosedChampionshipYear[]>;
  /**
   * Whether the league's year is closed, one indexed row: for the year close (not twice) and the plan
   * gate on a closed year's pages. Don't use for: anything a closed year holds (`findClosedYears`).
   */
  isClosed(key: LeagueChampionshipYearKey): Promise<boolean>;
  /**
   * The year's state, drafts that can never open aside.
   *
   * Due: a draft's covered slot lock passes (#3078): the lock is a time no status holds, and the draft stops holding the year open then.
   */
  readYearState(key: LeagueChampionshipYearKey, now: Date): Promise<ChampionshipYearState>;
  /**
   * What the league's championship calendar is read from: its counted contests by year (drafts
   * that can never open aside), its closed years, the slots still to finish in its open years (the
   * ones whose phases hold the year open in `readYearState`) and the current Season year of every active sport league, not
   * only the league's own: a league with no contests has none of its own.
   *
   * Due: a draft's covered slot lock passes (#3078): the lock is a time no status holds, and the draft stops counting then.
   */
  readCalendarInput(leagueId: string, now: Date): Promise<ChampionshipCalendarInput>;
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

/** One squad's final place in a closed year, as its close stored it (#2666). */
export interface LeagueChampionshipYearStandingRow {
  squadId: string;
  position: number;
  /** "T2" for a shared 2nd. */
  displayPosition: string;
  /** Tenths of a point. */
  points: number;
}

/** One squad's final place in a closed year with its tallies, as the close writes it (#3971). */
export interface LeagueChampionshipYearStandingRecord extends LeagueChampionshipYearStandingRow {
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
