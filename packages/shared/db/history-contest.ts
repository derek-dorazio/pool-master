/**
 * A final contest as the league's history is worked out from it (#874, #1996, #873), in one shape
 * for an open year's contests (`TrophyContests`) and a closed year's (`ClosedYearReader`):
 * with who won it, for the perpetual trophies (`TrophyRun`), with one squad's finish beside that,
 * for its plates and recurring contests (`SquadTrophyRun`), or with every squad's finish, for the record book
 * (`HistoryContest`).
 */

import type { ContestType, ContestTypeDefinition, EventNameFields, TrophyKey } from '../domain';

/**
 * A final contest named with its entry counts and nothing about who won it: a row of a year's
 * finished contests, for an open year (`OpenHistoryReader.readFinishedContests`) and a
 * closed one (`ClosedYearReader.findFinishedContests`) alike.
 */
export interface FinishedContest {
  /** Its row's id: the contest's in an open year, the closed year's saved row's in a closed one. Never a link (`contestId` is). */
  id: string;
  /** The contest itself, for the link to its page; null once a closed year's contest is gone. */
  contestId: string | null;
  name: string;
  contestType: ContestType;
  /** What its contest type is. */
  typeDefinition: ContestTypeDefinition;
  /** The sports league its events are in, such as "PGA Tour". */
  sportLeagueName: string;
  /** When it went final: its end, or for a contest with no end the time it settled. */
  completedAt: Date;
  /** How many entries it had, placed or not: a squares contest's field. */
  entryCount: number;
  /** Entries ranked in it; 0 when nobody placed. */
  rankedEntryCount: number;
}

/** The perpetual trophy a contest is a run of: its key and what the trophy is named from. */
export interface HistoryContestTrophy {
  key: TrophyKey;
  /** The setup's name, such as "Tiered Picks". */
  setupName: string;
  /** The proper name of the one slot definition it covers ("Masters"); null when it covers several, or the slot has no name. */
  soleSlotName: string | null;
  /** The name of the one event on its covered slots; null when it covers several or none. */
  event: EventNameFields | null;
}

/** A final contest as a run of a perpetual trophy: what names, dates and orders it on the trophy's plates. */
interface TrophyRunFacts {
  /**
   * Its row's id: the contest's in an open year, the closed year's saved row's in a closed one, so
   * a contest's changes when its year closes. Never a link, or what orders contests settled at the
   * same moment (their names do).
   */
  id: string;
  name: string;
  contestType: ContestType;
  sportLeagueId: string;
  sportLeagueName: string;
  /** Its Season: the id, the name ("2025-26") and the championship year that orders a sports league's Seasons. */
  season: { id: string; name: string; championshipYear: number };
  /** When it went final; null for a contest completed before the time was kept. */
  completedAt: Date | null;
  /** When it settled, which orders a squad's runs. */
  settledAt: Date;
}

/** A final contest that is a run of a perpetual trophy, with who won it: what the league's trophies page is worked out from. */
export interface TrophyRun extends TrophyRunFacts {
  trophy: HistoryContestTrophy;
  /** The squads in 1st place, several on a tie; none when nobody placed. */
  winnerSquadIds: readonly string[];
}

/** A trophy run with one squad's finish in it: what the squad's plates and recurring contests are worked out from. */
export interface SquadTrophyRun extends TrophyRun {
  /** The contest itself, for the link to its page; null once a closed year's contest is gone. */
  contestId: string | null;
  /** Entries ranked in it; 0 when nobody placed. */
  rankedEntryCount: number;
  /** Null when the squad did not place in it. */
  squadFinish: { place: number; tiedCount: number } | null;
}

/** A final contest with its squads' finishes. A squares contest, which has none, is never one. */
export interface HistoryContest extends TrophyRunFacts {
  /** The contest itself, for the link to its page; null once a closed year's contest is gone. */
  contestId: string | null;
  /**
   * The Season before its own in its sports league's order: the one with the next lower
   * championship year, so a skipped Season is no gap. Null for the first.
   */
  previousSeasonId: string | null;
  /** Entries ranked in it; 0 when nobody placed. */
  rankedEntryCount: number;
  /** Null when it earns no trophy. */
  trophy: HistoryContestTrophy | null;
  /** Each squad that placed, from its best entry, best place first; none when nobody placed. */
  finishes: ReadonlyArray<{ squadId: string; place: number; tiedCount: number }>;
}
