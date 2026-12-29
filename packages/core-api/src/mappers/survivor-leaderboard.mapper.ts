/**
 * A survivor contest's leaderboard → DTO (#719). `ContestService.getSurvivorLeaderboard` answers
 * with a `SurvivorLeaderboardModel`; the published `SurvivorLeaderboardResponse` is shaped here.
 */

import type { ContestStatus, HomeAway, MatchStatus, SportEventStatus, SurvivorContestRules, SurvivorWeekOutcome } from '@poolmaster/shared/domain';
import { markSharedPlaces } from '@poolmaster/shared/domain';
import type { SurvivorLeaderboardResponse } from '@poolmaster/shared/dto';

export interface SurvivorLeaderboardWeekRow {
  /** The covered slot the week is (#2016). */
  contestSeasonSlotId: string;
  sportEventId: string;
  weekNumber: number;
  name: string;
  /** Whether the week is one of several covered slots of its event (a playoff round). */
  roundOfEvent: boolean;
  startDate: Date;
  status: SportEventStatus;
  started: boolean;
  /** Every game final or called off, or the week cancelled: its outcome is known. */
  decided: boolean;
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
  teamScore: number | null;
  opponentScore: number | null;
}

export interface SurvivorLeaderboardEntryWeekRow {
  /** The covered slot the week is (#2016). */
  contestSeasonSlotId: string;
  sportEventId: string;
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
  /** The weeks that cost the entry a life, the one that put it out included. */
  livesLost: number;
  position: number;
  displayPosition: string;
  weeks: SurvivorLeaderboardEntryWeekRow[];
}

export interface SurvivorLeaderboardModel {
  contestId: string;
  contestStatus: ContestStatus;
  /** The contest's survivor rules, the ones its season was worked out by (#3162). */
  rules: SurvivorContestRules;
  /** The week the board opens on: the latest started, else the first (the pick'em board's rule). */
  currentWeekId: string | null;
  /** The current week has started and is not decided. */
  currentWeekLive: boolean;
  weeks: SurvivorLeaderboardWeekRow[];
  entries: SurvivorLeaderboardEntryRow[];
}

/** A leaderboard read (#3114) as the API answers it: the board it holds, mapped by `toSurvivorLeaderboardResponse` when it was computed. */
export function toSurvivorLeaderboardReadResponse(read: { board: SurvivorLeaderboardResponse }): SurvivorLeaderboardResponse {
  return read.board;
}

export function toSurvivorLeaderboardResponse(model: SurvivorLeaderboardModel): SurvivorLeaderboardResponse {
  return {
    contestId: model.contestId,
    contestStatus: model.contestStatus,
    rules: model.rules,
    currentWeekId: model.currentWeekId,
    currentWeekLive: model.currentWeekLive,
    weeks: model.weeks.map((week) => ({ ...week, startDate: week.startDate.toISOString() })),
    entries: markSharedPlaces(model.entries).map((entry) => ({
      ...entry,
      weeks: entry.weeks.map((week) => ({
        ...week,
        game: week.game === null ? null : { ...week.game, scheduledDate: week.game.scheduledDate?.toISOString() ?? null },
      })),
    })),
  };
}
