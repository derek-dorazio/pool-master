/**
 * A pick'em contest's leaderboard → DTO (#717). `ContestService.getPickEmLeaderboard` answers
 * with a `PickEmLeaderboardModel`; the published `PickEmLeaderboardResponse` is shaped here.
 */

import type { ContestStatus, MatchStatus, PickEmMode, PickOutcome, SportEventStatus } from '@poolmaster/shared/domain';
import type { ScoredWeekGameSide } from '../modules/selections/week-games';
import { markSharedPlaces } from '@poolmaster/shared/domain';
import type { PickEmLeaderboardResponse } from '@poolmaster/shared/dto';

export interface PickEmLeaderboardWeekRow {
  /** The covered slot the week is (#2016, 18.A0): what an entry's weeks and `currentWeekId` key by. */
  contestSeasonSlotId: string;
  sportEventId: string;
  name: string;
  startDate: Date;
  status: SportEventStatus;
  started: boolean;
  settled: boolean;
  gameCount: number;
  placedEntryCount: number;
  winnerEntryIds: string[];
}

export interface PickEmLeaderboardEntryWeekRow {
  /** The covered slot the week is kept on (#2016). */
  contestSeasonSlotId: string;
  sportEventId: string;
  submitted: boolean;
  points: number | null;
  position: number | null;
  displayPosition: string | null;
  weeklyWinner: boolean;
  correctPickCount: number | null;
  missedPicks: PickEmLeaderboardMissedPickRow[];
}

export interface PickEmLeaderboardMissedPickRow {
  teamName: string;
}

export interface PickEmLeaderboardEntryPickRow {
  sportEventRoundMatchId: string;
  sportEventParticipantId: string;
  outcome: PickOutcome;
}

export interface PickEmLeaderboardEntryRow {
  entryId: string;
  entryName: string;
  entryNumber: number;
  squadId: string;
  squadName: string;
  position: number | null;
  displayPosition: string | null;
  totalPoints: number;
  weeks: PickEmLeaderboardEntryWeekRow[];
  currentWeekPicks: PickEmLeaderboardEntryPickRow[];
}

export interface PickEmLeaderboardModel {
  contestId: string;
  contestStatus: ContestStatus;
  /** The current week's covered slot (18.A0). */
  currentWeekId: string | null;
  /** Whether the current week is being played: started and not yet settled (#3246). */
  currentWeekLive: boolean;
  mode: PickEmMode;
  againstTheSpread: boolean;
  /** A ranked pick'em's top N (#2165); null counts every game. */
  rankedTopN: number | null;
  weeks: PickEmLeaderboardWeekRow[];
  entries: PickEmLeaderboardEntryRow[];
  /** The current week's games once it has started (#3140), in its pick screen's order. */
  currentWeekGames: PickEmBoardGameRow[];
}

/** One game of the board's current week (#3140): when it starts, its status, and its sides. */
export interface PickEmBoardGameRow {
  sportEventRoundMatchId: string;
  kickoff: Date;
  kickoffScheduled: boolean;
  status: MatchStatus;
  sides: ScoredWeekGameSide[];
}

/** A leaderboard read (#3114) as the API answers it: the board it holds, mapped by `toPickEmLeaderboardResponse` when it was computed. */
export function toPickEmLeaderboardReadResponse(read: { board: PickEmLeaderboardResponse }): PickEmLeaderboardResponse {
  return read.board;
}

export function toPickEmLeaderboardResponse(model: PickEmLeaderboardModel): PickEmLeaderboardResponse {
  // A week's place is shared among the entries' results for that same week.
  const weeksBySlot = new Map<string, PickEmLeaderboardEntryWeekRow[]>();
  for (const week of model.entries.flatMap((entry) => entry.weeks)) {
    const results = weeksBySlot.get(week.contestSeasonSlotId);
    if (results) results.push(week);
    else weeksBySlot.set(week.contestSeasonSlotId, [week]);
  }
  const tiedWeeks = new Set<PickEmLeaderboardEntryWeekRow>();
  for (const results of weeksBySlot.values()) {
    for (const marked of markSharedPlaces(results.map((week) => ({ week, position: week.position })))) {
      if (marked.tied) tiedWeeks.add(marked.week);
    }
  }
  return {
    contestId: model.contestId,
    contestStatus: model.contestStatus,
    currentWeekId: model.currentWeekId,
    currentWeekLive: model.currentWeekLive,
    mode: model.mode,
    againstTheSpread: model.againstTheSpread,
    rankedTopN: model.rankedTopN,
    weeks: model.weeks.map((week) => ({
      ...week,
      startDate: week.startDate.toISOString(),
      winnerEntryIds: [...week.winnerEntryIds],
    })),
    entries: markSharedPlaces(model.entries).map((entry) => ({
      ...entry,
      weeks: entry.weeks.map((week) => ({ ...week, tied: tiedWeeks.has(week), missedPicks: week.missedPicks.map((miss) => ({ ...miss })) })),
      currentWeekPicks: entry.currentWeekPicks.map((pick) => ({ ...pick })),
    })),
    currentWeekGames: model.currentWeekGames.map((game) => ({
      ...game,
      kickoff: game.kickoff.toISOString(),
      sides: game.sides.map((side) => ({ ...side, team: side.team === null ? null : { ...side.team } })),
    })),
  };
}
