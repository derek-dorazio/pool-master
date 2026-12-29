/**
 * The leaderboard of a contest that picks a lineup → DTO (#248, #4097). `ContestService` works out
 * a `ContestLeaderboardModel`; `toLineupBoard` shapes its rows once, for the cache to keep,
 * `toLiveLineups` what the cache keeps beside them for opening one entry's row, and each answer
 * adds its own times (`toBoardReadResponse`).
 */
import {
  LeaderboardKind,
  ScoringDefinition,
  formatParticipantScore,
  markSharedPlaces,
  type ParticipantScoringDefinitionId,
} from '@poolmaster/shared/domain';
import type { ContestLeaderboardResponse } from '@poolmaster/shared/dto';
import type { LineupPickScore, LiveLineups } from '../modules/contests/board-detail';
import type { BoardCheckTimes } from '../modules/contests/contest-status-check';
import { pickedParticipantOfField } from './contest-entry-standing.mapper';
import { scoreText, toContestLeaderboardEvent, type ContestLeaderboardModel, type ScoredContestEntryPickRow } from './contests.mapper';
import { mapSportEventParticipantToDto } from './sport-event-participants.mapper';

/** The board as the cache keeps it: no time worked out from now. */
export type LineupBoard = Omit<ContestLeaderboardResponse, keyof BoardCheckTimes>;

export function toLineupBoard(model: ContestLeaderboardModel): LineupBoard {
  return {
    contestId: model.contestId,
    contestStatus: model.contestStatus,
    events: model.events.map(toContestLeaderboardEvent),
    standsLevel: model.standsLevel,
    sportEventId: model.sportEventId,
    countingRule: model.countingRule,
    currentRound: model.currentRound,
    entries: markSharedPlaces(model.entries).map(({ entryId, entryName, squadId, squadName, position, tied, displayPosition, score }) => ({
      id: entryId,
      name: entryName,
      squad: { id: squadId, name: squadName },
      position,
      tied,
      displayPosition,
      // A level board's entries read the level score (#2632), though none has a score.
      totalText: model.standsLevel ? formatParticipantScore(model.scoringDefinitionId, 0) : scoreText(model.scoringDefinitionId, score),
      standing: { kind: LeaderboardKind.ROSTER },
    })),
  };
}

/** The lineups scored with a board, by entry, and the shown event's field that names and explains their picks. */
export function toLiveLineups(model: ContestLeaderboardModel): LiveLineups {
  return {
    field: new Map(model.participants.map((row) => {
      const participant = mapSportEventParticipantToDto(row);
      return [participant.id, { ...pickedParticipantOfField(participant), shortName: participant.participant.shortName ?? null }];
    })),
    upsetBonus: model.upsetBonus,
    unplayedRoundToParText: scoreText(ScoringDefinition.STROKES_TO_PAR_TOTAL, model.unplayedRoundToPar),
    lineupsByEntry: new Map(model.entries.map((entry) => {
      const shown = entry.events.find((event) => event.sportEventId === model.sportEventId);
      return [entry.entryId, {
        slotResult: shown === undefined ? null : { displayPosition: shown.displayPosition, totalText: scoreText(model.scoringDefinitionId, shown.score) },
        picks: entry.picks.map((pick) => toLineupPickScore(pick, model.scoringDefinitionId)),
        picksOutsideField: entry.picksOutsideField.map(({ pickId, participantId, participantName, isAlive }) => ({ pickId, participantId, participantName, isAlive })),
      }];
    })),
  };
}

/** One pick of a lineup, scored: its score by the contest's scoring definition, with what explains it. */
export function toLineupPickScore({ pickId, sportEventParticipantId, isDropped, participant }: ScoredContestEntryPickRow, scoringDefinitionId: ParticipantScoringDefinitionId): LineupPickScore {
  return { pickId, sportEventParticipantId, isDropped, totalText: scoreText(scoringDefinitionId, participant.score), detail: participant.detail };
}
