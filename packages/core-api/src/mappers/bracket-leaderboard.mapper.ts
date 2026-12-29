/**
 * A bracket contest's leaderboard → DTO (#721). `ContestService` works out a
 * `BracketLeaderboardModel`; `toBracketBoard` shapes it once, for the cache to keep, and each
 * answer adds its own times (`toBracketLeaderboardReadResponse`).
 */

import { LeaderboardKind, markSharedPlaces, type ContestStatus } from '@poolmaster/shared/domain';
import type { BracketLeaderboardResponse } from '@poolmaster/shared/dto';
import type { BracketChampionPick } from '../modules/contests/bracket-standings';
import type { BoardCheckTimes } from '../modules/contests/contest-status-check';
import { toContestLeaderboardEvent, type ContestLeaderboardEventRow } from './contests.mapper';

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
  /** The entry's pick to win the final; null with no final pick standing. */
  champion: BracketChampionPick | null;
}

export interface BracketLeaderboardModel {
  contestId: string;
  contestStatus: ContestStatus;
  events: ContestLeaderboardEventRow[];
  standsLevel: boolean;
  eventCancelled: boolean;
  finalTotalPoints: number | null;
  entries: BracketLeaderboardEntryRow[];
}

/** The board as the cache keeps it: no time worked out from now. */
export type BracketBoard = Omit<BracketLeaderboardResponse, keyof BoardCheckTimes>;

export function toBracketBoard(model: BracketLeaderboardModel): BracketBoard {
  return {
    contestId: model.contestId,
    contestStatus: model.contestStatus,
    events: model.events.map(toContestLeaderboardEvent),
    standsLevel: model.standsLevel,
    eventCancelled: model.eventCancelled,
    finalTotalPoints: model.finalTotalPoints,
    entries: markSharedPlaces(model.entries).map(({ entryId, entryName, squadId, squadName, position, tied, displayPosition, points, maxPossiblePoints, champion }) => ({
      id: entryId,
      name: entryName,
      squad: { id: squadId, name: squadName },
      position,
      tied,
      displayPosition,
      totalText: String(points),
      standing: { kind: LeaderboardKind.BRACKET, maxPossiblePoints, champion: champion ? { ...champion } : null },
    })),
  };
}

/** A leaderboard read (#3114) as the API answers it: the kept board, with when this answer was made and when to ask again. */
export function toBracketLeaderboardReadResponse(read: { board: BracketBoard; times: BoardCheckTimes }): BracketLeaderboardResponse {
  const { answeredAt, checkAgainAt } = read.times;
  return { ...read.board, answeredAt: answeredAt.toISOString(), checkAgainAt: checkAgainAt?.toISOString() ?? null };
}
