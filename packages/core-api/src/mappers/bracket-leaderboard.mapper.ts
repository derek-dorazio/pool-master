/**
 * A bracket contest's leaderboard → DTO (#721). `ContestService.getBracketLeaderboard` answers
 * with a `BracketLeaderboardModel`; the published `BracketLeaderboardResponse` is shaped here.
 */

import type { ContestStatus } from '@poolmaster/shared/domain';
import { markSharedPlaces } from '@poolmaster/shared/domain';
import type { BracketLeaderboardResponse } from '@poolmaster/shared/dto';
import type { BracketChampionPick } from '../modules/contests/bracket-standings';

export interface BracketLeaderboardEntryRow {
  entryId: string;
  entryName: string;
  entryNumber: number;
  squadId: string;
  squadName: string;
  position: number;
  displayPosition: string;
  points: number;
  maxPossiblePoints: number;
  correctPickCount: number;
  tiebreakerValue: number | null;
  /** The entry's pick to win the final; null with no final pick standing. */
  champion: BracketChampionPick | null;
}

export interface BracketLeaderboardModel {
  contestId: string;
  contestStatus: ContestStatus;
  sportEventId: string;
  eventCancelled: boolean;
  gameCount: number;
  finalTotalPoints: number | null;
  entries: BracketLeaderboardEntryRow[];
}

/** A leaderboard read (#3114) as the API answers it: the board it holds, mapped by `toBracketLeaderboardResponse` when it was computed. */
export function toBracketLeaderboardReadResponse(read: { board: BracketLeaderboardResponse }): BracketLeaderboardResponse {
  return read.board;
}

export function toBracketLeaderboardResponse(model: BracketLeaderboardModel): BracketLeaderboardResponse {
  return {
    contestId: model.contestId,
    contestStatus: model.contestStatus,
    sportEventId: model.sportEventId,
    eventCancelled: model.eventCancelled,
    gameCount: model.gameCount,
    finalTotalPoints: model.finalTotalPoints,
    entries: markSharedPlaces(model.entries).map((entry) => ({ ...entry, champion: entry.champion ? { ...entry.champion } : null })),
  };
}
