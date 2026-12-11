import type { BackgroundJobRequest, ChampionshipCalendarInput, ChampionshipYearSeasonSlots, ChampionshipYearStatus, ChampionshipProfile, ContestSquadFinish, ContestStatus, ContestType, EventNameFields, League, PlatformPointsProfile, PointsProfile, PointsProfilePlace, SettledContestSquadFinish, TemplateCoverageMode } from '../domain';
import type { LeagueCupSettings } from './ports';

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
 * or after `finishedSince` (League Home's recent finals), or the listed contests.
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
  /** Every finish of the league, of every year, in the order their contests settled. */
  findByLeague(leagueId: string): Promise<SettledContestSquadFinish[]>;
  /**
   * The league's finishes of one championship year; with `settledSince`, only those whose contest settled at or after it (#1782).
   * Cases:
   * - whole-year: every finish of the year
   * - settled-since: only those whose contest settled at or after the moment
   * Due: a since-window: League Home's recent finals, the finishes settled in the last few days.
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
   */
  findFinalContests(leagueId: string, filter: FinalContestFilter): Promise<FinalContest[]>;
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

/** A league's closed championship years (#2021): read by the year close, history and Create contest. */
export interface LeagueChampionshipYearRepository {
  findClosedYears(leagueId: string): Promise<ClosedChampionshipYear[]>;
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
   * Closes the year, freezing the league's points and championship profiles as they stand (#2035),
   * with its standings and the close's follow-up jobs in the same transaction; false, with no jobs
   * written, when it was already closed, which a close never undoes.
   */
  close(key: LeagueChampionshipYearKey, closedAt: Date, standings: readonly LeagueChampionshipYearStandingRow[], jobs: readonly BackgroundJobRequest[]): Promise<boolean>;
  /**
   * Stores a closed year's standings when it has none: a year closed before the close stored them
   * (#2666). The close and its frozen profiles are kept. False when it has them already.
   */
  storeMissingStandings(key: LeagueChampionshipYearKey, standings: readonly LeagueChampionshipYearStandingRow[]): Promise<boolean>;
}

/** One squad's final place in a closed year, as the close writes it (#2666). */
export interface LeagueChampionshipYearStandingRow {
  squadId: string;
  position: number;
  /** "T2" for a shared 2nd. */
  displayPosition: string;
  /** Tenths of a point. */
  points: number;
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

/** One global championship year (#2666) as its row stands: OPEN, or SETTLED with when. */
export interface ChampionshipYearRow {
  year: number;
  status: ChampionshipYearStatus;
  settledAt: Date | null;
}

/** The global championship years (#2666): what the hourly year check reads and settles. */
export interface ChampionshipYearRepository {
  /** The OPEN years, oldest first. */
  findOpenYears(): Promise<number[]>;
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
  /** Marks the year SETTLED; false when it was settled already. */
  settle(year: number, settledAt: Date): Promise<boolean>;
  /**
   * The league years closed with no standings stored, in a league with a squad: closed before the
   * close stored them (#2666). The year-end job stores each one's.
   */
  findClosedYearsWithoutStandings(): Promise<LeagueChampionshipYearKey[]>;
}

/**
 * Points profiles (#2035): platform ones seeded by migration and each league's own custom points.
 * Select-only (#2364): a profile is made or deleted, never changed.
 */
export interface PointsProfileRepository {
  /** What a league can pick: every platform profile, then the league's own one it names, if any. */
  findForLeague(leagueId: string): Promise<PointsProfile[]>;
  /** Every platform profile, by code, with its places: what the root admin's Profiles page lists (#2483). */
  findPlatform(): Promise<PlatformPointsProfile[]>;
  findByIds(ids: readonly string[]): Promise<PointsProfile[]>;
  /** The league's own profile with exactly these places, made when it has none. */
  findOrCreateForLeague(leagueId: string, places: readonly PointsProfilePlace[]): Promise<PointsProfile>;
  /** Deletes a league's own profile nothing names any more: 0 once deleted, how many name it when it stays, null when no league owns that id (a platform profile, or gone). */
  deleteUnlessUsed(id: string): Promise<number | null>;
}

/**
 * The league write a cup settings change makes, only ever inside `LeagueCupSettingsTransaction`
 * with the points profile it may make, so it is not on `LeagueRepository`.
 */
export interface LeagueCupSettingsWriter {
  /** Replaces the league's cup name, points and championship profiles and Hall of Lame switch. */
  replaceCupSettings(id: string, settings: LeagueCupSettings): Promise<League>;
}

/** The writes a change of a league's points profile makes together (#2035). */
export interface LeagueCupSettingsRepositories {
  leagues: LeagueCupSettingsWriter;
  pointsProfiles: Pick<PointsProfileRepository, 'findOrCreateForLeague'>;
}

/**
 * Runs `work` in one transaction (#2035): the league's own custom points profile and the league
 * row naming it commit together, so a failed league write never leaves a profile nothing names.
 */
export interface LeagueCupSettingsTransaction {
  run<T>(work: (repos: LeagueCupSettingsRepositories) => Promise<T>): Promise<T>;
}

/** Championship profiles (#2035): seeded by migration, select-only. */
export interface ChampionshipProfileRepository {
  findAll(): Promise<ChampionshipProfile[]>;
  findByIds(ids: readonly string[]): Promise<ChampionshipProfile[]>;
}
