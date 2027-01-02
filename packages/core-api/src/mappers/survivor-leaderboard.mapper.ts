/**
 * A survivor contest's leaderboard → DTO (#719, #4097). `ContestService` works out a
 * `SurvivorLeaderboardModel`; `toSurvivorBoard` shapes its rows once, for the cache to keep, and
 * each answer adds its own times (`toBoardReadResponse`).
 */

import type { HomeAway, MatchSideOutcome, MatchStatus, SportEventStatus, SurvivorContestRules, SurvivorWeekOutcome, CheckTimes, PodiumPlace, ContestStatus } from '@poolmaster/shared/domain';
import { LeaderboardKind, markSharedPlaces } from '@poolmaster/shared/domain';
import type { SurvivorLeaderboardResponse } from '@poolmaster/shared/dto';

export interface SurvivorLeaderboardWeekRow {
  /** The covered slot the week is (#2016). */
  contestSeasonSlotId: string;
  name: string;
  status: SportEventStatus;
  started: boolean;
  /** The entries still in after the week, which its results email says. */
  aliveCount: number;
}

/** A shown pick's game (#1757), from the picked team's side. */
export interface SurvivorLeaderboardPickGameRow {
  opponent: string;
  opponentShortName: string | null;
  /** The picked team's side in the game. */
  sideNumber: number;
  /** Where the picked team played: its side's place in the game's first Game. */
  homeAway: HomeAway;
  scheduledDate: Date | null;
  status: MatchStatus;
  /** How the picked team came out of the game. */
  outcome: MatchSideOutcome;
  teamScore: number | null;
  opponentScore: number | null;
}

export interface SurvivorLeaderboardEntryWeekRow {
  /** The covered slot the week is (#2016). */
  contestSeasonSlotId: string;
  outcome: SurvivorWeekOutcome | null;
  team: string | null;
  teamShortName: string | null;
  /** Shown with the team, so null whenever it is. */
  game: SurvivorLeaderboardPickGameRow | null;
}

export interface SurvivorLeaderboardEntryRow {
  entryId: string;
  entryName: string;
  entryNumber: number;
  squadId: string;
  squadName: string;
  alive: boolean;
  /** The week that put the entry out, by its covered slot (#2634); null while it is in. */
  eliminatedInSlotId: string | null;
  weeksSurvived: number;
  /** The lives the entry has left (#1754): 0 once it is out. */
  livesLeft: number;
  position: number;
  displayPosition: string;
  /** Its place on the final board's podium (`contestPodiumPlace`). */
  podiumPlace: PodiumPlace | null;
  weeks: SurvivorLeaderboardEntryWeekRow[];
}

export interface SurvivorLeaderboardModel {
  contestId: string;
  contestStatus: ContestStatus;
  /** The contest is live and no week has been survived or lost by any entry yet. */
  standsLevel: boolean;
  /** The contest's survivor rules, the ones its season was worked out by (#3162). */
  rules: SurvivorContestRules;
  /** How many entries are still in. */
  stillInCount: number;
  /** The week the board opens on: the latest started, else the first (the pick'em board's rule). */
  currentWeekId: string | null;
  /** The current week when it has started and is not decided, else null: the one whose picks each row shows. */
  liveWeekId: string | null;
  /** The contest is over, so a row states no lives left. */
  isFinal: boolean;
  weeks: SurvivorLeaderboardWeekRow[];
  entries: SurvivorLeaderboardEntryRow[];
}

/** The board as the cache keeps it: no time worked out from now. */
export type SurvivorBoard = Omit<SurvivorLeaderboardResponse, keyof CheckTimes>;

/** An entry's pick in the week being played, once its game has kicked off; the model holds no team before then. */
function currentWeekPickOf(entry: SurvivorLeaderboardEntryRow, liveWeekId: string | null) {
  const week = entry.weeks.find((each) => each.contestSeasonSlotId === liveWeekId);
  return week === undefined || week.team === null ? null : { team: week.team, teamShortName: week.teamShortName };
}

export function toSurvivorBoard(model: SurvivorLeaderboardModel): SurvivorBoard {
  return {
    contestId: model.contestId,
    contestStatus: model.contestStatus,
    entryCount: model.entries.length,
    stillInCount: model.stillInCount,
    standsLevel: model.standsLevel,
    rules: model.rules,
    currentWeekId: model.currentWeekId,
    weeks: model.weeks.map(({ contestSeasonSlotId, name, status, started }) => ({ contestSeasonSlotId, name, status, started })),
    entries: markSharedPlaces(model.entries).map((entry) => ({
      id: entry.entryId,
      name: entry.entryName,
      squad: { id: entry.squadId, name: entry.squadName },
      position: entry.position,
      tied: entry.tied,
      displayPosition: entry.displayPosition,
      podiumPlace: entry.podiumPlace,
      totalText: String(entry.weeksSurvived),
      standing: {
        kind: LeaderboardKind.SURVIVOR,
        alive: entry.alive,
        eliminatedInSlotId: entry.eliminatedInSlotId,
        livesLeft: model.isFinal ? null : entry.livesLeft,
        currentWeekPick: currentWeekPickOf(entry, model.liveWeekId),
      },
    })),
  };
}
