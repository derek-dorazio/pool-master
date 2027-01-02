/**
 * A bracket contest's leaderboard → DTO (#721). `ContestService` works out a
 * `BracketLeaderboardModel`; `toBracketBoard` shapes it once, for the cache to keep, and each
 * answer adds its own times (`toBoardReadResponse`).
 */

import { LeaderboardKind, markSharedPlaces, type ContestStatus, type PodiumPlace, type SeriesFormat, type CheckTimes } from '@poolmaster/shared/domain';
import type { BracketLeaderboardResponse } from '@poolmaster/shared/dto';
import type { BracketChampionPick } from '../modules/contests/bracket-standings';
import { toContestLeaderboardEvent, type ContestLeaderboardEventRow } from './contests.mapper';

export interface BracketLeaderboardEntryRow {
  entryId: string;
  entryName: string;
  entryNumber: number;
  squadId: string;
  squadName: string;
  position: number;
  displayPosition: string;
  /** Its place on the final board's podium (`contestPodiumPlace`). */
  podiumPlace: PodiumPlace | null;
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
  /** How the final is won, which says which of its Games `finalTotalPoints` is (#4622). */
  tiebreakerSeriesFormat: SeriesFormat | null;
  entries: BracketLeaderboardEntryRow[];
}

/** The board as the cache keeps it: no time worked out from now, and nothing of the viewer's. */
export type BracketBoard = Omit<BracketLeaderboardResponse, keyof CheckTimes | 'myBestEntryId'>;

export function toBracketBoard(model: BracketLeaderboardModel): BracketBoard {
  return {
    contestId: model.contestId,
    contestStatus: model.contestStatus,
    events: model.events.map(toContestLeaderboardEvent),
    entryCount: model.entries.length,
    standsLevel: model.standsLevel,
    eventCancelled: model.eventCancelled,
    finalTotalPoints: model.finalTotalPoints,
    tiebreakerSeriesFormat: model.tiebreakerSeriesFormat,
    entries: markSharedPlaces(model.entries).map(({ entryId, entryName, squadId, squadName, position, tied, displayPosition, podiumPlace, points, maxPossiblePoints, champion }) => ({
      id: entryId,
      name: entryName,
      squad: { id: squadId, name: squadName },
      position,
      tied,
      displayPosition,
      podiumPlace,
      totalText: String(points),
      standing: { kind: LeaderboardKind.BRACKET, maxPossiblePoints, champion: champion ? { ...champion } : null },
    })),
  };
}
