import type { ChampionshipCalendarInput, ContestSquadFinish, CupWeight, LeagueYearReview, ContestType, SettledContestSquadFinish } from '../domain';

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

/**
 * A final squares contest's own result (#2022): it writes no finishes, so History reads the squads
 * holding a winning box and each placed squad's best settled place from the squares result.
 */
export interface SquaresContestResult {
  contestId: string;
  /** Each squad holding a winning box, once. */
  winnerSquadIds: string[];
  /** Each entry's settled place, with its squad; an entry with no place is left out. */
  entryPlaces: Array<{ squadId: string; position: number }>;
}

/** Which final contests to read (#2021): one championship year's, or those named. */
/**
 * Which final contests to read: a championship year's, optionally only those that went final at
 * or after `finishedSince` (League Home's recent finals), or the listed contests.
 */
export type FinalContestFilter = { championshipYear: number; finishedSince?: Date } | { contestIds: readonly string[] };

/**
 * A final contest of exactly one event (#874): what a perpetual trophy is built from. Until #2024
 * a trophy is keyed by the slot definitions the event covers (#2010): each Season has a slot of
 * each, so the same definitions and contest type again is the same contest run again.
 */
export interface SeriesContest {
  id: string;
  contestType: ContestType;
  cupWeight: CupWeight;
  /** The slot definitions of the event's Season slots, in play order; empty for an event with none. */
  slotDefinitionIds: string[];
  /** The event's name, such as "Masters Tournament 2026". */
  eventName: string;
  /** The league's proper name for the first of those definitions, such as "Masters"; null when it has none. */
  slotName: string | null;
  sportLeagueName: string;
  /** The year the edition's Season is named for: the 2026 Masters. */
  championshipYear: number;
  /** When it went final; null for a contest completed before the time was kept. */
  completedAt: Date | null;
  /** The event's games, counted: how many, over how many rounds, and how many send their winner on. */
  games: { count: number; roundCount: number; sendingWinnerOn: number };
}

/** Each squad's finish in a settled contest (#863, #2022), written at settlement and read by league and year. */
export interface ChampionshipRepository {
  /** Writes a contest's finishes as it first settles; one already written for its contest and squad is kept. Answers how many it wrote. */
  insertContestFinishes(finishes: readonly ContestSquadFinish[]): Promise<number>;
  /**
   * Replaces a re-settled contest's finishes with these (18.B), all or none: its squads placed
   * again, one no longer placed gone. Answers how many it wrote.
   */
  replaceContestFinishes(contestId: string, finishes: readonly ContestSquadFinish[]): Promise<number>;
  /** Every finish of the league, of every year, in the order their contests settled. */
  findByLeague(leagueId: string): Promise<SettledContestSquadFinish[]>;
  /** The league's finishes of one championship year; with `settledSince`, only those whose contest settled at or after it (#1782). */
  findByLeagueYear(leagueId: string, championshipYear: number, settledSince?: Date): Promise<SettledContestSquadFinish[]>;
  /** The places of every finish the squad has in the league, counted or not (#2022: its all-time medals). */
  findSquadPlaces(leagueId: string, squadId: string): Promise<number[]>;
  /** Whether the league has a counted finish in the year. */
  hasCountedFinish(leagueId: string, year: number): Promise<boolean>;
  /** The league's open and live contests that will count once final, by their championship year (#2021). */
  countUnfinishedContestsByYear(leagueId: string): Promise<ReadonlyMap<number, number>>;
  /** The league's completed contests of one championship year, or those named (#837, #2021). */
  findFinalContests(leagueId: string, filter: FinalContestFilter): Promise<FinalContest[]>;
  /** The results of the squares contests named (#2022), one per contest named, in no order. */
  findSquaresResults(contestIds: readonly string[]): Promise<SquaresContestResult[]>;
  /** The league's completed contests of exactly one event, with the slot definitions it covers (#874, #2010). */
  findSeriesContests(leagueId: string): Promise<SeriesContest[]>;
}

/** Whether a league's year in review was sent (#872 slice 4). */
export interface LeagueYearReviewRepository {
  findByLeagueYear(leagueId: string, championshipYear: number): Promise<LeagueYearReview | null>;
  /** Records the send; null when one is already recorded for the league and year. */
  create(review: Omit<LeagueYearReview, 'sentAt'>): Promise<LeagueYearReview | null>;
}

/** A league's closed championship year (#2021): closed once, never reopened. */
export interface ClosedChampionshipYear {
  championshipYear: number;
  closedAt: Date;
}

/** What still holds a league's championship year open (#2021), as the year close reads it. */
export interface ChampionshipYearState {
  /** The league's contests in the year, drafts that can never open aside. */
  contestCount: number;
  /** Of those, the ones not yet final. */
  unfinishedContestCount: number;
  /**
   * The year's Season phases not yet COMPLETED, in the sport leagues of those contests (#2158): only
   * phases with a real Season slot, since a phase with none has nothing to play. A phase's status is
   * its competitions', and theirs their real slots' (`seasonCompetitionStatusOf`), so a test slot
   * never holds a year open; a contest covering one holds it until the contest is final.
   */
  unfinishedSeasonPhaseCount: number;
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
  readYearState(key: LeagueChampionshipYearKey, now: Date): Promise<ChampionshipYearState>;
  /**
   * What the league's championship calendar is read from: its counted contests by year (drafts
   * that can never open aside), its closed years, the slots still to finish in its open years (the
   * ones whose phases hold the year open in `readYearState`) and the current Season year of every active sport league, not
   * only the league's own: a league with no contests has none of its own.
   */
  readCalendarInput(leagueId: string, now: Date): Promise<ChampionshipCalendarInput>;
  /** Closes the year; false when it was already closed, which a close never undoes. */
  close(key: LeagueChampionshipYearKey, closedAt: Date): Promise<boolean>;
  /** The league and championship year of a contest; null when it is gone. */
  findContestYear(contestId: string): Promise<LeagueChampionshipYearKey | null>;
  /** Each league with a contest in the Season, with that Season's year. */
  findLeagueYearsOfSeason(sportLeagueSeasonId: string): Promise<LeagueChampionshipYearKey[]>;
}
