/**
 * A pick'em contest's leaderboard → DTO (#717, #4097). `ContestService` works out a
 * `PickEmLeaderboardModel`; `toPickEmBoard` shapes its rows once, for the cache to keep, and each
 * answer adds its own times (`toBoardReadResponse`).
 */

import { LeaderboardKind, markSharedPlaces, type ContestStatus, type PodiumPlace, type MatchStatus, type PickEmMode, type SportEventStatus, type CheckTimes } from '@poolmaster/shared/domain';
import type { PickEmLeaderboardResponse } from '@poolmaster/shared/dto';
import type { ScoredWeekGameSide } from '../modules/selections/week-games';

export interface PickEmLeaderboardWeekRow {
  /** The covered slot the week is (#2016, 18.A0): what an entry's weeks and `currentWeekId` key by. */
  contestSeasonSlotId: string;
  name: string;
  status: SportEventStatus;
  started: boolean;
  /** The week's winners once it has settled, which its results email names: filled for a week the read named, and empty for any other. */
  winnerEntryIds: string[];
}

/** An entry's own points and place in one week: what an opened row and a week's results email say. */
export interface PickEmLeaderboardEntryWeekRow {
  contestSeasonSlotId: string;
  points: number | null;
  position: number | null;
  displayPosition: string | null;
  correctPickCount: number | null;
}

export interface PickEmLeaderboardEntryRow {
  entryId: string;
  entryName: string;
  entryNumber: number;
  squadId: string;
  squadName: string;
  position: number | null;
  displayPosition: string | null;
  /** Its place on the final board's podium (`contestPodiumPlace`). */
  podiumPlace: PodiumPlace | null;
  totalPoints: number;
  /** Its picks right over every week so far. */
  correctPickCount: number;
  /** Its picks that would come true if the games being played ended now; null while no week is being played. */
  winningInPlayPickCount: number | null;
  /** Its weeks whose own standings the read loaded (#4098): each being played and each settled week the read named, never every settled week. */
  weeks: PickEmLeaderboardEntryWeekRow[];
}

export interface PickEmLeaderboardModel {
  contestId: string;
  contestStatus: ContestStatus;
  standsLevel: boolean;
  /** The current week's covered slot (18.A0). */
  currentWeekId: string | null;
  mode: PickEmMode;
  againstTheSpread: boolean;
  /** A ranked pick'em's top N (#2165); null counts every game. */
  rankedTopN: number | null;
  weeks: PickEmLeaderboardWeekRow[];
  entries: PickEmLeaderboardEntryRow[];
}

/** One game of a pick'em week (#3140): when it starts, its status, and its sides. */
export interface PickEmBoardGameRow {
  sportEventRoundMatchId: string;
  kickoff: Date;
  kickoffScheduled: boolean;
  status: MatchStatus;
  isNeutralSite: boolean;
  /** In the order a schedule names them (`matchScheduleNaming`). */
  sides: ScoredWeekGameSide[];
}

/** The board as the cache keeps it: no time worked out from now. */
export type PickEmBoard = Omit<PickEmLeaderboardResponse, keyof CheckTimes>;

export function toPickEmBoard(model: PickEmLeaderboardModel): PickEmBoard {
  return {
    contestId: model.contestId,
    contestStatus: model.contestStatus,
    entryCount: model.entries.length,
    standsLevel: model.standsLevel,
    currentWeekId: model.currentWeekId,
    mode: model.mode,
    againstTheSpread: model.againstTheSpread,
    rankedTopN: model.rankedTopN,
    weeks: model.weeks.map(({ contestSeasonSlotId, name, status, started }) => ({ contestSeasonSlotId, name, status, started })),
    entries: markSharedPlaces(model.entries).map(({ entryId, entryName, squadId, squadName, position, tied, displayPosition, podiumPlace, totalPoints, correctPickCount, winningInPlayPickCount }) => ({
      id: entryId,
      name: entryName,
      squad: { id: squadId, name: squadName },
      position,
      tied,
      displayPosition,
      podiumPlace,
      totalText: String(totalPoints),
      standing: { kind: LeaderboardKind.PICK_EM, correctPickCount, winningInPlayPickCount },
    })),
  };
}
